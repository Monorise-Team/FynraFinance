/**
 * Testy integracyjne API wydatków i kursów NBP (etap 1b i 1c) na prawdziwym PostgreSQL z RLS
 * oraz atrapie `createFakeCore` (NBP i magazyn S3 podstawione lokalnie w testach).
 */
import type { Authenticated, Session } from "@monorise-team/auth/next";
import { FYNRAFINANCE_PERMISSIONS } from "@fynrafinance/contracts";
import { DEFAULT_EXPENSE_CATEGORIES } from "@fynrafinance/db";
import {
  createFakeCore,
  type CreatedEmployeeWithAccount,
  type FakeCore,
  type FakeOrganizationBuilder,
} from "@monorise-team/testing";
import { jwtVerify } from "jose";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as categoriesByIdRoute from "@/app/api/v1/expense-categories/[id]/route";
import * as categoriesRoute from "@/app/api/v1/expense-categories/route";
import * as approveRoute from "@/app/api/v1/expenses/[id]/approve/route";
import * as documentByIdRoute from "@/app/api/v1/expenses/[id]/documents/[documentId]/route";
import * as documentsRoute from "@/app/api/v1/expenses/[id]/documents/route";
import * as exchangeRateRoute from "@/app/api/v1/expenses/[id]/exchange-rate/route";
import * as rejectRoute from "@/app/api/v1/expenses/[id]/reject/route";
import * as expenseByIdRoute from "@/app/api/v1/expenses/[id]/route";
import * as settleRoute from "@/app/api/v1/expenses/[id]/settle/route";
import * as submitRoute from "@/app/api/v1/expenses/[id]/submit/route";
import * as withdrawRoute from "@/app/api/v1/expenses/[id]/withdraw/route";
import * as expensesRoute from "@/app/api/v1/expenses/route";
import * as unitsRoute from "@/app/api/v1/units/route";
import { getAuth } from "@/server/auth";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { invalidateDirectoryCache } from "@/server/core-directory";
import {
  CORE_AUDIT_WRITE_SCOPE,
  CORE_DIRECTORY_READ_SCOPE,
  CORE_EVENTS_READ_SCOPE,
  CORE_EVENTS_PUBLISH_SCOPE,
  CORE_NOTIFICATIONS_SEND_SCOPE,
  CORE_PERMISSIONS_READ_SCOPE,
  CORE_PERMISSIONS_REGISTER_SCOPE,
  CORE_USAGE_REPORT_SCOPE,
} from "@/server/core-machine";
import { getDb } from "@/server/db";
import { setFileStorageForTests } from "@/server/file-storage";
import { invalidatePermissionCache } from "@/server/permissions";
import { resetStorageLimitForTests } from "@/server/storage-limit";
import { runStorageUsageJobOnce } from "@/server/storage-usage-job";

const API = "http://fynra.localhost:3700";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.expenses.test";
const FAKE_NBP_URL = "http://nbp.expenses.test";
const CLIENT_ID = "fynrafinance-web";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";
const PDF_BYTES = new TextEncoder().encode("%PDF-1.4\n%test\n");

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- w testach czytamy koperty API swobodnie
type TestEnvelope = { data: any; meta: any; error: any };

function call<P = Record<string, never>>(
  handler: (request: NextRequest, context: { params: Promise<P> }) => Promise<Response>,
  path: string,
  init: { method?: string; body?: unknown; token?: string; headers?: Record<string, string> } = {},
  params = {} as P,
) {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { host: "fynra.localhost:3700", ...init.headers };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.token) {
    headers.authorization = `Bearer ${init.token}`;
  } else if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    headers.origin ??= API;
  }
  const request = new NextRequest(`${BASE}${path}`, {
    method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return handler(request, { params: Promise.resolve(params) }).then(async (response) => ({
    status: response.status,
    headers: response.headers,
    body:
      response.status === 204
        ? ({ data: null, meta: null, error: null } as TestEnvelope)
        : ((await response.json()) as TestEnvelope),
  }));
}

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let globex: FakeOrganizationBuilder;

let unitKrakowId: string;

let jan: CreatedEmployeeWithAccount;
let anna: CreatedEmployeeWithAccount;
let ewa: CreatedEmployeeWithAccount;
let warsawManager: CreatedEmployeeWithAccount;
let celina: CreatedEmployeeWithAccount;

let janToken: string;
let annaToken: string;
let ewaToken: string;
let warsawManagerToken: string;
let celinaToken: string;

const memoryObjects = new Map<string, { bytes: Uint8Array; contentType: string }>();

interface CapturedNotification {
  readonly organizationId: string;
  readonly idempotencyKey: string | null;
  readonly body: { recipientAccountId: string; category: string; title: string; body: string; actionUrl?: string };
}
let capturedNotifications: CapturedNotification[] = [];
const NOTIFICATIONS_PATH = /^\/core\/v1\/organizations\/([^/]+)\/notifications$/;

function setupStubbedStorage(): void {
  memoryObjects.clear();
  setFileStorageForTests({
    async putObject(key, body, contentType) {
      memoryObjects.set(key, { bytes: new Uint8Array(body), contentType });
    },
    async getObject(key) {
      const stored = memoryObjects.get(key);
      if (!stored) throw new Error(`Missing test object ${key}`);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(stored.bytes);
          controller.close();
        },
      });
      return { body: stream, contentLength: stored.bytes.byteLength };
    },
    async deleteObject(key) {
      memoryObjects.delete(key);
    },
    async listObjects(prefix) {
      return { keys: [...memoryObjects.keys()].filter((key) => key.startsWith(prefix)).sort() };
    },
  });
}

async function mockBrowserSession(employee: CreatedEmployeeWithAccount, org: FakeOrganizationBuilder) {
  const coreToken = await org.signUserToken(employee.accountId, { audience: fakeCore.coreApiUrl });
  const context = {
    accountId: employee.accountId,
    organizationId: org.id,
    employeeId: employee.employeeId,
    sessionId: "sesja-expenses-test",
    authzRevision: employee.account.authzRevision,
    methods: [],
    mfa: false,
    clientId: CLIENT_ID,
    scopes: ["openid", "profile", "email", "offline_access"],
    expiresAt: new Date(Date.now() + 5 * 60_000),
  };
  const session: Session = {
    context,
    mfa: false,
    profile: { email: employee.account.email, name: `${employee.firstName} ${employee.lastName}` },
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
    accessToken: async () => coreToken,
    setCookies: [],
  };
  const authenticated: Authenticated = { context, via: "session", session, setCookies: [] };
  return vi.spyOn(getAuth(), "authenticate").mockResolvedValue(authenticated);
}

function createTestFetch(nbpHandler: (url: URL) => Response | Promise<Response>): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? (init ? new Request(input, init) : input) : new Request(input, init);
    const url = new URL(request.url);

    if (url.origin === FAKE_NBP_URL) {
      return nbpHandler(url);
    }

    const notificationsMatch =
      url.origin === FAKE_CORE_URL && request.method.toUpperCase() === "POST"
        ? NOTIFICATIONS_PATH.exec(url.pathname)
        : null;
    if (notificationsMatch) {
      capturedNotifications.push({
        organizationId: decodeURIComponent(notificationsMatch[1]!),
        idempotencyKey: request.headers.get("idempotency-key"),
        body: (await request.json()) as CapturedNotification["body"],
      });
      return new Response(
        JSON.stringify({
          data: { id: crypto.randomUUID(), status: "QUEUED", skipReason: null },
          meta: { requestId: "req_notif_ok" },
          error: null,
        }),
        { status: 202, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.origin === FAKE_CORE_URL && request.method.toUpperCase() === "GET" && url.pathname === "/core/v1/units") {
      const authHeader = request.headers.get("authorization") ?? "";
      const token = authHeader.slice(7).trim();
      const { payload } = await jwtVerify(token, fakeCore.issuer.localJWKSet, {
        issuer: fakeCore.issuerUrl,
        audience: fakeCore.coreApiUrl,
        algorithms: ["EdDSA"],
      });
      const org = fakeCore.getOrganization(String(payload.org_id ?? ""));
      const items = [...(org?.data.units.values() ?? [])].map((unit) => ({
        id: unit.id,
        name: unit.name,
        type: unit.type,
        status: unit.status,
        parentId: unit.parentId,
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      }));
      return new Response(
        JSON.stringify({ data: items, meta: { requestId: "req_units", nextCursor: null }, error: null }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    return fakeCore.fetch(input, init);
  }) as typeof fetch;
}

async function seedActors() {
  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("fynrafinance");
  const krakow = acme.addUnit({ name: "Oddział Kraków", type: "BRANCH" });
  const warszawa = acme.addUnit({ name: "Oddział Warszawa", type: "BRANCH" });
  unitKrakowId = krakow.id;

  const employeeRoleId = acme.addRole({
    name: "Pracownik",
    product: "fynrafinance",
    permissions: [FYNRAFINANCE_PERMISSIONS.keys["expenses.submit"]],
  }).id;
  const managerRoleId = acme.addRole({
    name: "Kierownik",
    product: "fynrafinance",
    permissions: [
      FYNRAFINANCE_PERMISSIONS.keys["expenses.submit"],
      FYNRAFINANCE_PERMISSIONS.keys["expenses.read"],
      FYNRAFINANCE_PERMISSIONS.keys["expenses.approve"],
    ],
  }).id;
  const accountantRoleId = acme.addRole({
    name: "Księgowość",
    product: "fynrafinance",
    permissions: [
      FYNRAFINANCE_PERMISSIONS.keys["expenses.read"],
      FYNRAFINANCE_PERMISSIONS.keys["entries.manage"],
      FYNRAFINANCE_PERMISSIONS.keys["settings.manage"],
    ],
  }).id;

  jan = acme.addEmployee({ firstName: "Jan", lastName: "Kowalski", unitIds: [krakow.id], products: ["fynrafinance"] });
  anna = acme.addEmployee({ firstName: "Anna", lastName: "Nowak", unitIds: [krakow.id], products: ["fynrafinance"] });
  ewa = acme.addEmployee({ firstName: "Ewa", lastName: "Zielińska", products: ["fynrafinance"] });
  warsawManager = acme.addEmployee({
    firstName: "Marek",
    lastName: "Wiśniewski",
    unitIds: [warszawa.id],
    products: ["fynrafinance"],
  });

  acme.addUnitMember({ unitId: krakow.id, employeeId: anna.employeeId, role: "LEADER" });
  acme.assignRole({ accountId: jan.accountId, roleId: employeeRoleId, scope: { type: "UNIT", unitId: krakow.id } });
  acme.assignRole({ accountId: anna.accountId, roleId: managerRoleId, scope: { type: "UNIT", unitId: krakow.id } });
  acme.assignRole({ accountId: ewa.accountId, roleId: accountantRoleId, scope: { type: "ORGANIZATION" } });
  acme.assignRole({
    accountId: warsawManager.accountId,
    roleId: managerRoleId,
    scope: { type: "UNIT", unitId: warszawa.id },
  });

  globex = fakeCore.organization({ name: "Globex", domain: "globex.test" });
  globex.grantEntitlement("fynrafinance");
  const globexRoleId = globex.addRole({
    name: "Księgowość",
    product: "fynrafinance",
    permissions: [FYNRAFINANCE_PERMISSIONS.keys["expenses.read"]],
  }).id;
  celina = globex.addEmployee({ firstName: "Celina", lastName: "Wójcik", products: ["fynrafinance"] });
  globex.assignRole({ accountId: celina.accountId, roleId: globexRoleId, scope: { type: "ORGANIZATION" } });

  janToken = await acme.signUserToken(jan.accountId, { audience: API });
  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
  ewaToken = await acme.signUserToken(ewa.accountId, { audience: API });
  warsawManagerToken = await acme.signUserToken(warsawManager.accountId, { audience: API });
  celinaToken = await globex.signUserToken(celina.accountId, { audience: API });
}

beforeAll(async () => {
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    products: [
      {
        key: "fynrafinance",
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        scopes: [
          CORE_PERMISSIONS_REGISTER_SCOPE,
          CORE_PERMISSIONS_READ_SCOPE,
          CORE_DIRECTORY_READ_SCOPE,
          CORE_EVENTS_READ_SCOPE,
          CORE_EVENTS_PUBLISH_SCOPE,
          CORE_NOTIFICATIONS_SEND_SCOPE,
          CORE_AUDIT_WRITE_SCOPE,
          CORE_USAGE_REPORT_SCOPE,
        ],
      },
    ],
  });
  setCoreRetryForTests({ attempts: 1, baseDelayMs: 1, maxDelayMs: 1 });
});

beforeEach(async () => {
  fakeCore.reset();
  capturedNotifications = [];
  await seedActors();
  setupStubbedStorage();
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  process.env.FYNRAFINANCE_NBP_API_URL = FAKE_NBP_URL;
  delete process.env.FYNRAFINANCE_CORE_JWKS;
  invalidatePermissionCache();
  invalidateDirectoryCache();
  resetMachineCoreTokenCache();
  resetStorageLimitForTests();
});

afterEach(() => {
  setFileStorageForTests(null);
  vi.restoreAllMocks();
});

afterAll(async () => {
  setCoreRetryForTests();
  await getDb().$disconnect();
});

describe("API wydatków i kursów NBP (etap 1b i 1c)", () => {
  it("przeprowadza pełny obieg wydatku PLN z dokumentem PDF: szkic -> złożenie -> akceptacja -> rozliczenie", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(createTestFetch(() => new Response(null, { status: 404 })));

    const sessionSpy = await mockBrowserSession(jan, acme);
    const unitsRes = await call(unitsRoute.GET, "/units");
    expect(unitsRes.status).toBe(200);
    expect(unitsRes.body.data.myUnitIds).toEqual([unitKrakowId]);
    sessionSpy.mockRestore();

    const catsRes = await call(categoriesRoute.GET, "/expense-categories", { token: janToken });
    expect(catsRes.status).toBe(200);
    const magCategory = catsRes.body.data.find((c: { name: string }) => c.name === "Materiały magazynowe");
    expect(magCategory).toBeDefined();

    const createRes = await call(expensesRoute.POST, "/expenses", {
      method: "POST",
      token: janToken,
      body: {
        unitId: unitKrakowId,
        categoryId: magCategory.id,
        merchantName: "Hurtownia Folia",
        merchantTaxId: "pl 123-456-32-18",
        documentDate: "2026-12-07",
        description: "Folia stretch",
        lines: [{ netAmount: 50000, vatRate: "23" }],
      },
    });
    expect(createRes.status).toBe(201);
    const expenseId: string = createRes.body.data.id;
    expect(createRes.body.data).toMatchObject({
      status: "DRAFT",
      merchantTaxId: "PL1234563218",
      grossAmount: 61500,
      grossAmountPln: 61500,
      canEdit: true,
      canSubmit: true,
      canDelete: true,
    });

    const pdfBytes = new TextEncoder().encode("%PDF-1.4\n%test\n");
    const formData = new FormData();
    formData.append("file", new Blob([pdfBytes], { type: "application/pdf" }), "faktura.pdf");
    const uploadRes = await documentsRoute.POST(
      new NextRequest(`${BASE}/expenses/${expenseId}/documents`, {
        method: "POST",
        headers: { host: "fynra.localhost:3700", authorization: `Bearer ${janToken}` },
        body: formData,
      }),
      { params: Promise.resolve({ id: expenseId }) },
    );
    expect(uploadRes.status).toBe(201);
    const uploadedDoc = (await uploadRes.json()) as TestEnvelope;
    const documentId: string = uploadedDoc.data.id;

    const submitRes = await call(
      submitRoute.POST,
      `/expenses/${expenseId}/submit`,
      { method: "POST", token: janToken },
      { id: expenseId },
    );
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.status).toBe("SUBMITTED");
    // E-mail do Anny (kierowniczka Krakowa z expenses.approve), nie do autora ani kierownika z Warszawy
    expect(capturedNotifications).toHaveLength(1);
    expect(capturedNotifications[0]).toMatchObject({
      organizationId: acme.id,
      body: {
        recipientAccountId: anna.accountId,
        category: "fynrafinance.expenses",
        title: "Wydatek do akceptacji: Jan Kowalski",
        actionUrl: "http://fynrafinance.localhost:3700/#wydatki",
      },
    });

    const downloadRes = await documentByIdRoute.GET(
      new NextRequest(`${BASE}/expenses/${expenseId}/documents/${documentId}`, {
        method: "GET",
        headers: { host: "fynra.localhost:3700", authorization: `Bearer ${annaToken}` },
      }),
      { params: Promise.resolve({ id: expenseId, documentId }) },
    );
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get("content-disposition")).toContain("attachment;");
    expect(downloadRes.headers.get("x-content-type-options")).toBe("nosniff");

    const approveRes = await call(
      approveRoute.POST,
      `/expenses/${expenseId}/approve`,
      { method: "POST", token: annaToken },
      { id: expenseId },
    );
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.status).toBe("APPROVED");
    expect(capturedNotifications).toHaveLength(2);
    expect(capturedNotifications[1]).toMatchObject({
      body: { recipientAccountId: jan.accountId, title: "Wydatek zaakceptowany" },
    });
    expect(capturedNotifications[1]?.body.body).toContain("Decyzja: Anna Nowak.");
    expect(approveRes.body.data.canSettle).toBe(false);

    const settleRes = await call(
      settleRoute.POST,
      `/expenses/${expenseId}/settle`,
      { method: "POST", token: ewaToken },
      { id: expenseId },
    );
    expect(settleRes.status).toBe(200);
    expect(settleRes.body.data.status).toBe("SETTLED");
    expect(settleRes.body.data.events.map((e: { type: string }) => e.type)).toEqual([
      "CREATED",
      "SUBMITTED",
      "APPROVED",
      "SETTLED",
    ]);

    const listAllRes = await call(expensesRoute.GET, "/expenses?scope=all&status=SETTLED", { token: annaToken });
    expect(listAllRes.status).toBe(200);
    expect(listAllRes.body.data.some((item: { id: string }) => item.id === expenseId)).toBe(true);
  });

  it("blokuje samoakceptację, ukrywa wydatki innych jednostek/firm jako 404 oraz obsługuje wycofanie i usunięcie szkicu", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(createTestFetch(() => new Response(null, { status: 404 })));

    const catsRes = await call(categoriesRoute.GET, "/expense-categories", { token: annaToken });
    const categoryId: string = catsRes.body.data[0].id;

    // Anna (ma expenses.approve na Kraków) składa własny wydatek i nie może go zaakceptować ani odrzucić
    const created = await call(expensesRoute.POST, "/expenses", {
      method: "POST",
      token: annaToken,
      body: {
        unitId: unitKrakowId,
        categoryId,
        merchantName: "Księgarnia",
        documentDate: "2026-12-07",
        lines: [{ netAmount: 10000, vatRate: "5" }],
      },
    });
    const expenseId: string = created.body.data.id;

    await call(
      submitRoute.POST,
      `/expenses/${expenseId}/submit`,
      { method: "POST", token: annaToken },
      { id: expenseId },
    );

    const selfApprove = await call(
      approveRoute.POST,
      `/expenses/${expenseId}/approve`,
      { method: "POST", token: annaToken },
      { id: expenseId },
    );
    expect(selfApprove.status).toBe(403);
    expect(selfApprove.body.error.code).toBe("SELF_APPROVAL_FORBIDDEN");

    const selfReject = await call(
      rejectRoute.POST,
      `/expenses/${expenseId}/reject`,
      { method: "POST", token: annaToken, body: { reason: "Test" } },
      { id: expenseId },
    );
    expect(selfReject.status).toBe(403);
    expect(selfReject.body.error.code).toBe("SELF_APPROVAL_FORBIDDEN");

    // Kierownik z Warszawy oraz osoba z innej firmy dostają 404 (404 przed 403)
    expect(
      (await call(expenseByIdRoute.GET, `/expenses/${expenseId}`, { token: warsawManagerToken }, { id: expenseId }))
        .status,
    ).toBe(404);
    expect(
      (
        await call(
          approveRoute.POST,
          `/expenses/${expenseId}/approve`,
          { method: "POST", token: warsawManagerToken },
          { id: expenseId },
        )
      ).status,
    ).toBe(404);
    expect(
      (await call(expenseByIdRoute.GET, `/expenses/${expenseId}`, { token: celinaToken }, { id: expenseId })).status,
    ).toBe(404);

    // Wycofanie i usunięcie szkicu
    const withdrawn = await call(
      withdrawRoute.POST,
      `/expenses/${expenseId}/withdraw`,
      { method: "POST", token: annaToken },
      { id: expenseId },
    );
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.data.status).toBe("DRAFT");

    const deleted = await call(
      expenseByIdRoute.DELETE,
      `/expenses/${expenseId}`,
      { method: "DELETE", token: annaToken },
      { id: expenseId },
    );
    expect(deleted.status).toBe(204);
  });

  it("pobiera kurs NBP dla EUR i pozwala księgowości wpisać kurs ręcznie przy awarii NBP dla CHF", async () => {
    let chfFailed = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(
      createTestFetch((url) => {
        if (url.pathname.includes("/rates/A/EUR/")) {
          return new Response(
            JSON.stringify({
              table: "A",
              currency: "euro",
              code: "EUR",
              rates: [{ no: "236/A/NBP/2026", effectiveDate: "2026-12-04", mid: 4.2954 }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        chfFailed = true;
        return new Response(null, { status: 404 });
      }),
    );

    const catsRes = await call(categoriesRoute.GET, "/expense-categories", { token: janToken });
    const categoryId: string = catsRes.body.data[0].id;

    // 1. EUR z udanym NBP
    const eurDraft = await call(expensesRoute.POST, "/expenses", {
      method: "POST",
      token: janToken,
      body: {
        unitId: unitKrakowId,
        categoryId,
        merchantName: "Cloud GmbH",
        documentDate: "2026-12-07",
        currency: "EUR",
        lines: [{ netAmount: 12000, vatRate: "oo" }],
      },
    });
    const eurId: string = eurDraft.body.data.id;
    const eurSubmitted = await call(
      submitRoute.POST,
      `/expenses/${eurId}/submit`,
      { method: "POST", token: janToken },
      { id: eurId },
    );
    expect(eurSubmitted.status).toBe(200);
    expect(eurSubmitted.body.data).toMatchObject({
      needsExchangeRate: false,
      exchangeRate: "4.2954",
      exchangeRateDate: "2026-12-04",
      exchangeRateTable: "236/A/NBP/2026",
      exchangeRateSource: "NBP",
      grossAmountPln: 51545,
    });

    // 2. CHF z błędem NBP -> złożenie z pustym kursem -> brak rozliczenia (409) -> ręczny kurs -> rozliczenie
    const chfDraft = await call(expensesRoute.POST, "/expenses", {
      method: "POST",
      token: janToken,
      body: {
        unitId: unitKrakowId,
        categoryId,
        merchantName: "Swiss Host AG",
        documentDate: "2026-12-14",
        currency: "CHF",
        lines: [{ netAmount: 10000, vatRate: "np" }],
      },
    });
    const chfId: string = chfDraft.body.data.id;
    const chfSubmitted = await call(
      submitRoute.POST,
      `/expenses/${chfId}/submit`,
      { method: "POST", token: janToken },
      { id: chfId },
    );
    expect(chfFailed).toBe(true);
    expect(chfSubmitted.status).toBe(200);
    expect(chfSubmitted.body.data.needsExchangeRate).toBe(true);
    expect(chfSubmitted.body.data.exchangeRate).toBeNull();

    await call(approveRoute.POST, `/expenses/${chfId}/approve`, { method: "POST", token: annaToken }, { id: chfId });

    const blockedSettle = await call(
      settleRoute.POST,
      `/expenses/${chfId}/settle`,
      { method: "POST", token: ewaToken },
      { id: chfId },
    );
    expect(blockedSettle.status).toBe(409);
    expect(blockedSettle.body.error.code).toBe("EXCHANGE_RATE_REQUIRED");

    const manualRate = await call(
      exchangeRateRoute.PUT,
      `/expenses/${chfId}/exchange-rate`,
      { method: "PUT", token: ewaToken, body: { rate: "4.5000", date: "2026-12-11" } },
      { id: chfId },
    );
    expect(manualRate.status).toBe(200);
    expect(manualRate.body.data).toMatchObject({
      exchangeRateSource: "MANUAL",
      needsExchangeRate: false,
      grossAmountPln: 45000,
    });
    expect(
      manualRate.body.data.events.some(
        (e: { type: string; note: string | null }) => e.type === "RATE_CHANGED" && e.note === "— → 4,5000",
      ),
    ).toBe(true);

    const settled = await call(
      settleRoute.POST,
      `/expenses/${chfId}/settle`,
      { method: "POST", token: ewaToken },
      { id: chfId },
    );
    expect(settled.status).toBe(200);
    expect(settled.body.data.status).toBe("SETTLED");
  });

  it("zasila domyślne kategorie raz, pilnuje settings.manage w zakresie całej firmy i blokuje usunięcie używanej kategorii", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(createTestFetch(() => new Response(null, { status: 404 })));

    const unitAdminRoleId = acme.addRole({
      name: "Admin jednostki",
      product: "fynrafinance",
      permissions: [FYNRAFINANCE_PERMISSIONS.keys["settings.manage"]],
    }).id;
    const unitAdmin = acme.addEmployee({ firstName: "Piotr", lastName: "Lis", products: ["fynrafinance"] });
    acme.assignRole({
      accountId: unitAdmin.accountId,
      roleId: unitAdminRoleId,
      scope: { type: "UNIT", unitId: unitKrakowId },
    });
    const unitAdminToken = await acme.signUserToken(unitAdmin.accountId, { audience: API });

    const firstGet = await call(categoriesRoute.GET, "/expense-categories", { token: janToken });
    expect(firstGet.status).toBe(200);
    expect(firstGet.body.data).toHaveLength(DEFAULT_EXPENSE_CATEGORIES.length);

    // Uprawnienie ograniczone do jednostki nie daje prawa do ustawień ani includeInactive
    expect(
      (await call(categoriesRoute.GET, "/expense-categories?includeInactive=true", { token: unitAdminToken })).status,
    ).toBe(403);
    expect(
      (
        await call(categoriesRoute.POST, "/expense-categories", {
          method: "POST",
          token: unitAdminToken,
          body: { name: "Test" },
        })
      ).status,
    ).toBe(403);

    // Księgowość w zakresie całej firmy zarządza kategoriami
    const created = await call(categoriesRoute.POST, "/expense-categories", {
      method: "POST",
      token: ewaToken,
      body: { name: "Kurier" },
    });
    expect(created.status).toBe(201);
    const createdId: string = created.body.data.id;

    const updated = await call(
      categoriesByIdRoute.PATCH,
      `/expense-categories/${createdId}`,
      { method: "PATCH", token: ewaToken, body: { name: "Przesyłki kurierskie", active: false } },
      { id: createdId },
    );
    expect(updated.status).toBe(200);
    expect(updated.body.data.active).toBe(false);

    const deletedUnused = await call(
      categoriesByIdRoute.DELETE,
      `/expense-categories/${createdId}`,
      { method: "DELETE", token: ewaToken },
      { id: createdId },
    );
    expect(deletedUnused.status).toBe(204);

    // Używana kategoria zwraca 409 CATEGORY_IN_USE
    const usedCatId: string = firstGet.body.data[0].id;
    await call(expensesRoute.POST, "/expenses", {
      method: "POST",
      token: janToken,
      body: { categoryId: usedCatId },
    });
    const deleteUsed = await call(
      categoriesByIdRoute.DELETE,
      `/expense-categories/${usedCatId}`,
      { method: "DELETE", token: ewaToken },
      { id: usedCatId },
    );
    expect(deleteUsed.status).toBe(409);
    expect(deleteUsed.body.error.code).toBe("CATEGORY_IN_USE");
  });

  it("liczy dokumenty do wspólnego limitu firmy z Core, zgłasza zużycie i przyjmuje pliki przy awarii Core (K-22)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(createTestFetch(() => new Response(null, { status: 404 })));
    const used = () => fakeCore.productUsage(acme.id, "fynrafinance");
    const uploadPdf = async (expenseId: string) => {
      const formData = new FormData();
      formData.append("file", new Blob([PDF_BYTES], { type: "application/pdf" }), "faktura.pdf");
      const response = await documentsRoute.POST(
        new NextRequest(`${BASE}/expenses/${expenseId}/documents`, {
          method: "POST",
          headers: { host: "fynra.localhost:3700", authorization: `Bearer ${janToken}` },
          body: formData,
        }),
        { params: Promise.resolve({ id: expenseId }) },
      );
      return { status: response.status, body: (await response.json()) as TestEnvelope };
    };
    const created = await call(expensesRoute.POST, "/expenses", { method: "POST", token: janToken, body: {} });
    expect(created.status).toBe(201);
    const expenseId: string = created.body.data.id;

    // Pliki innych aplikacji zajmują prawie cały limit: mieści się jeden dokument, a z dwóch naraz przechodzi jeden
    const size = PDF_BYTES.byteLength;
    fakeCore.setStorageLimit(acme.id, 1000);
    fakeCore.setProductUsage(acme.id, "kivotasks", 1000 - size - 1);
    const results = await Promise.all([uploadPdf(expenseId), uploadPdf(expenseId)]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    const refused = results.find((result) => result.status === 409)!;
    expect(refused.body.error.code).toBe("STORAGE_QUOTA_EXCEEDED");
    expect(refused.body.error.message).toContain("Firma wykorzystała miejsce na pliki");
    // Plik odrzuconego dokumentu nie zostaje w magazynie
    expect(memoryObjects.size).toBe(1);

    // Przeliczenie raz na dobę bierze firmę z listy i zgłasza aktualną sumę
    await runStorageUsageJobOnce({ organizationIds: [acme.id] });
    expect(used()).toBe(size);

    // Usunięcie szkicu zwalnia miejsce
    const deleted = await call(
      expenseByIdRoute.DELETE,
      `/expenses/${expenseId}`,
      { method: "DELETE", token: janToken },
      { id: expenseId },
    );
    expect(deleted.status).toBe(204);
    await runStorageUsageJobOnce({ organizationIds: [acme.id] });
    expect(used()).toBe(0);

    // Awaria Core nie blokuje dokumentów, nawet gdy ostatnio znany limit był pełny
    resetStorageLimitForTests();
    fakeCore.setProductUsage(acme.id, "kivotasks", 1000);
    fakeCore.failNext("reportProductUsage", { networkError: true });
    const second = await call(expensesRoute.POST, "/expenses", { method: "POST", token: janToken, body: {} });
    expect((await uploadPdf(second.body.data.id)).status).toBe(201);
  });
});
