/**
 * Testy integracyjne etapu 3a+3b: raport przychodów i kosztów w zakresie `reports.read` z poddrzewem
 * jednostek, plik CSV i eksport miesiąca dla biura rachunkowego (ZIP). Prawdziwy PostgreSQL z RLS
 * i atrapa `createFakeCore`.
 */
import { FYNRAFINANCE_PERMISSIONS } from "@fynrafinance/contracts";
import {
  createFakeCore,
  type CreatedEmployeeWithAccount,
  type FakeCore,
  type FakeOrganizationBuilder,
} from "@monorise-team/testing";
import { strFromU8, unzipSync } from "fflate";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as expenseCategoriesRoute from "@/app/api/v1/expense-categories/route";
import * as approveRoute from "@/app/api/v1/expenses/[id]/approve/route";
import * as documentsRoute from "@/app/api/v1/expenses/[id]/documents/route";
import * as submitRoute from "@/app/api/v1/expenses/[id]/submit/route";
import * as expensesRoute from "@/app/api/v1/expenses/route";
import * as accountingExportRoute from "@/app/api/v1/exports/accounting/route";
import * as incomeCategoriesRoute from "@/app/api/v1/income-categories/route";
import * as incomesRoute from "@/app/api/v1/incomes/route";
import * as reportCsvRoute from "@/app/api/v1/reports/summary.csv/route";
import * as reportRoute from "@/app/api/v1/reports/summary/route";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { invalidateDirectoryCache } from "@/server/core-directory";
import {
  CORE_AUDIT_WRITE_SCOPE,
  CORE_DIRECTORY_READ_SCOPE,
  CORE_EVENTS_PUBLISH_SCOPE,
  CORE_EVENTS_READ_SCOPE,
  CORE_NOTIFICATIONS_SEND_SCOPE,
  CORE_PERMISSIONS_READ_SCOPE,
  CORE_PERMISSIONS_REGISTER_SCOPE,
} from "@/server/core-machine";
import { getDb } from "@/server/db";
import { setFileStorageForTests } from "@/server/file-storage";
import { invalidatePermissionCache } from "@/server/permissions";

const API = "http://fynra.localhost:3700";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.reports.test";
const FAKE_NBP_URL = "http://nbp.reports.test";
const KEYS = FYNRAFINANCE_PERMISSIONS.keys;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- w testach czytamy koperty API swobodnie
type TestEnvelope = { data: any; meta: any; error: any };

function call<P = Record<string, never>>(
  handler: (request: NextRequest, context: { params: Promise<P> }) => Promise<Response>,
  path: string,
  init: { method?: string; body?: unknown; token: string },
  params = {} as P,
) {
  const headers: Record<string, string> = { host: "fynra.localhost:3700", authorization: `Bearer ${init.token}` };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const request = new NextRequest(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return handler(request, { params: Promise.resolve(params) }).then(async (response) => ({
    status: response.status,
    body:
      response.status === 204
        ? ({ data: null, meta: null, error: null } as TestEnvelope)
        : ((await response.json()) as TestEnvelope),
  }));
}

interface CapturedNotification {
  readonly idempotencyKey: string | null;
  readonly body: { recipientAccountId: string; category: string; title: string; body: string; actionUrl?: string };
}
let notifications: CapturedNotification[] = [];
const memoryObjects = new Map<string, Uint8Array>();

function stubFetch(): void {
  vi.spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? (init ? new Request(input, init) : input) : new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === FAKE_NBP_URL) return new Response(null, { status: 404 });
    if (request.method === "POST" && /^\/core\/v1\/organizations\/[^/]+\/notifications$/.test(url.pathname)) {
      notifications.push({
        idempotencyKey: request.headers.get("idempotency-key"),
        body: (await request.json()) as CapturedNotification["body"],
      });
      return new Response(
        JSON.stringify({
          data: { id: crypto.randomUUID(), status: "QUEUED", skipReason: null },
          meta: {},
          error: null,
        }),
        { status: 202, headers: { "Content-Type": "application/json" } },
      );
    }
    return fakeCore.fetch(input, init);
  }) as typeof fetch);
}

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let krakowId: string;
let krakowSalesId: string;
let warsawId: string;
let jan: CreatedEmployeeWithAccount;
let anna: CreatedEmployeeWithAccount;
let ewa: CreatedEmployeeWithAccount;
let janToken: string;
let annaToken: string;
let ewaToken: string;

async function seedActors() {
  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("fynrafinance");
  krakowId = acme.addUnit({ name: "Oddział Kraków", type: "BRANCH" }).id;
  krakowSalesId = acme.addUnit({ name: "Sprzedaż Kraków", type: "TEAM", parentId: krakowId }).id;
  warsawId = acme.addUnit({ name: "Oddział Warszawa", type: "BRANCH" }).id;

  const employeeRole = acme.addRole({
    name: "Pracownik",
    product: "fynrafinance",
    permissions: [KEYS["expenses.submit"]],
  }).id;
  const managerRole = acme.addRole({
    name: "Kierownik",
    product: "fynrafinance",
    permissions: [KEYS["expenses.read"], KEYS["expenses.approve"], KEYS["budgets.read"], KEYS["reports.read"]],
  }).id;
  const accountantRole = acme.addRole({
    name: "Księgowość",
    product: "fynrafinance",
    permissions: [
      KEYS["expenses.read"],
      KEYS["entries.manage"],
      KEYS["budgets.read"],
      KEYS["budgets.manage"],
      KEYS["reports.read"],
      KEYS["settings.manage"],
    ],
  }).id;

  jan = acme.addEmployee({ firstName: "Jan", lastName: "Kowalski", unitIds: [krakowId], products: ["fynrafinance"] });
  anna = acme.addEmployee({ firstName: "Anna", lastName: "Nowak", unitIds: [krakowId], products: ["fynrafinance"] });
  ewa = acme.addEmployee({ firstName: "Ewa", lastName: "Zielińska", products: ["fynrafinance"] });
  acme.addUnitMember({ unitId: krakowId, employeeId: anna.employeeId, role: "LEADER" });
  acme.assignRole({ accountId: jan.accountId, roleId: employeeRole, scope: { type: "UNIT", unitId: krakowId } });
  acme.assignRole({ accountId: anna.accountId, roleId: managerRole, scope: { type: "UNIT", unitId: krakowId } });
  acme.assignRole({ accountId: ewa.accountId, roleId: accountantRole, scope: { type: "ORGANIZATION" } });

  janToken = await acme.signUserToken(jan.accountId, { audience: API });
  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
  ewaToken = await acme.signUserToken(ewa.accountId, { audience: API });
}

beforeAll(async () => {
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    products: [
      {
        key: "fynrafinance",
        clientId: "fynrafinance-web",
        clientSecret: "sekret-klienta-tylko-do-testow",
        scopes: [
          CORE_PERMISSIONS_REGISTER_SCOPE,
          CORE_PERMISSIONS_READ_SCOPE,
          CORE_DIRECTORY_READ_SCOPE,
          CORE_EVENTS_READ_SCOPE,
          CORE_EVENTS_PUBLISH_SCOPE,
          CORE_NOTIFICATIONS_SEND_SCOPE,
          CORE_AUDIT_WRITE_SCOPE,
        ],
      },
    ],
  });
  setCoreRetryForTests({ attempts: 1, baseDelayMs: 1, maxDelayMs: 1 });
});

beforeEach(async () => {
  fakeCore.reset();
  notifications = [];
  await seedActors();
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  process.env.FYNRAFINANCE_NBP_API_URL = FAKE_NBP_URL;
  delete process.env.FYNRAFINANCE_CORE_JWKS;
  invalidatePermissionCache();
  invalidateDirectoryCache();
  resetMachineCoreTokenCache();
  stubFetch();
  memoryObjects.clear();
  setFileStorageForTests({
    async putObject(key, bytes) {
      memoryObjects.set(key, new Uint8Array(bytes));
    },
    async getObject(key) {
      const stored = memoryObjects.get(key);
      if (!stored) throw new Error(`Missing test object ${key}`);
      return {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(stored);
            controller.close();
          },
        }),
        contentLength: stored.byteLength,
      };
    },
    async deleteObject(key) {
      memoryObjects.delete(key);
    },
    async listObjects(prefix) {
      return { keys: [...memoryObjects.keys()].filter((key) => key.startsWith(prefix)).sort() };
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  setFileStorageForTests(null);
  setCoreRetryForTests();
  await getDb().$disconnect();
});

function raw(
  handler: (request: NextRequest, context: { params: Promise<Record<string, never>> }) => Promise<Response>,
  path: string,
  token: string,
): Promise<Response> {
  const request = new NextRequest(`${BASE}${path}`, {
    headers: { host: "fynra.localhost:3700", authorization: `Bearer ${token}` },
  });
  return handler(request, { params: Promise.resolve({}) });
}

/** Wydatek Jana w Krakowie z dokumentem PDF, złożony; z `approve` od razu zaakceptowany przez Annę. */
async function addExpense(netAmount: number, merchantName: string, approve: boolean): Promise<string> {
  const categories = await call(expenseCategoriesRoute.GET, "/expense-categories", { token: janToken });
  const created = await call(expensesRoute.POST, "/expenses", {
    method: "POST",
    token: janToken,
    body: {
      unitId: krakowId,
      categoryId: categories.body.data[0].id,
      merchantName,
      documentDate: "2026-12-07",
      lines: [{ netAmount, vatRate: "23" }],
    },
  });
  expect(created.status).toBe(201);
  const id: string = created.body.data.id;
  const formData = new FormData();
  formData.append(
    "file",
    new Blob([new TextEncoder().encode("%PDF-1.4\n%test\n")], { type: "application/pdf" }),
    "skan.pdf",
  );
  const upload = await documentsRoute.POST(
    new NextRequest(`${BASE}/expenses/${id}/documents`, {
      method: "POST",
      headers: { host: "fynra.localhost:3700", authorization: `Bearer ${janToken}` },
      body: formData,
    }),
    { params: Promise.resolve({ id }) },
  );
  expect(upload.status).toBe(201);
  expect(
    (await call(submitRoute.POST, `/expenses/${id}/submit`, { method: "POST", token: janToken }, { id })).status,
  ).toBe(200);
  if (approve) {
    const approved = await call(
      approveRoute.POST,
      `/expenses/${id}/approve`,
      { method: "POST", token: annaToken },
      { id },
    );
    expect(approved.status).toBe(200);
  }
  return id;
}

async function addIncome(unitId: string, netAmount: number, currency = "PLN"): Promise<void> {
  const categories = await call(incomeCategoriesRoute.GET, "/income-categories", { token: ewaToken });
  const created = await call(incomesRoute.POST, "/incomes", {
    method: "POST",
    token: ewaToken,
    body: {
      unitId,
      categoryId: categories.body.data[0].id,
      customerName: "=Beta sp. z o.o.",
      documentNumber: "FS/12/2026",
      documentDate: "2026-12-08",
      currency,
      lines: [{ netAmount, vatRate: "23" }],
    },
  });
  expect(created.status).toBe(201);
}

async function seedMonth(): Promise<void> {
  await addExpense(20000, "Orlen S.A.", true);
  await addExpense(10000, "Hurtownia Folia", false);
  await addIncome(krakowSalesId, 30000);
  await addIncome(warsawId, 50000);
  await addIncome(warsawId, 7000, "EUR");
}

describe("Raporty (etap 3a)", () => {
  it("liczy przychody, koszty, wydatki w akceptacji i wynik w zakresie osoby, z poddrzewem jednostek", async () => {
    await seedMonth();

    const ewaReport = await call(reportRoute.GET, "/reports/summary?period=QUARTER&periodStart=2026-10-01", {
      token: ewaToken,
    });
    expect(ewaReport.status).toBe(200);
    expect(ewaReport.body.data.totals).toEqual({
      incomeAmount: 80000,
      costAmount: 20000,
      pendingCostAmount: 10000,
      resultAmount: 60000,
      missingRateCount: 1,
    });
    expect(ewaReport.body.data.months.map((month: { month: string }) => month.month)).toEqual([
      "2026-10",
      "2026-11",
      "2026-12",
    ]);
    const krakow = ewaReport.body.data.units.find((row: { unitId: string }) => row.unitId === krakowId);
    expect(krakow).toMatchObject({
      depth: 0,
      own: { costAmount: 20000, incomeAmount: 0 },
      total: { incomeAmount: 30000 },
    });

    const annaReport = await call(reportRoute.GET, "/reports/summary?period=MONTH&periodStart=2026-12-01", {
      token: annaToken,
    });
    expect(annaReport.status).toBe(200);
    expect(annaReport.body.data.totals).toMatchObject({ incomeAmount: 30000, costAmount: 20000, resultAmount: 10000 });
    expect(annaReport.body.data.units.map((row: { unitId: string }) => row.unitId)).toEqual([krakowId, krakowSalesId]);

    const annaWarsaw = await call(
      reportRoute.GET,
      `/reports/summary?period=MONTH&periodStart=2026-12-01&unitId=${warsawId}`,
      {
        token: annaToken,
      },
    );
    expect(annaWarsaw.status).toBe(403);
    expect(
      (await call(reportRoute.GET, "/reports/summary?period=MONTH&periodStart=2026-12-01", { token: janToken })).status,
    ).toBe(403);
    const badStart = await call(reportRoute.GET, "/reports/summary?period=QUARTER&periodStart=2026-11-01", {
      token: ewaToken,
    });
    expect(badStart.status).toBe(422);

    const csv = await raw(reportCsvRoute.GET, "/reports/summary.csv?period=MONTH&periodStart=2026-12-01", ewaToken);
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-disposition")).toContain("fynrafinance-raport-2026-12.csv");
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await csv.arrayBuffer());
    expect(text.startsWith("\uFEFFRodzaj;Jednostka;Kategoria;Miesiąc;Netto PLN;Pozycje bez kursu\r\n")).toBe(true);
    // Bez sesji przeglądarki nazwy jednostek z Core są niedostępne: w pliku zostaje identyfikator.
    expect(text).toContain(`;${krakowSalesId};`);
    expect(text).toContain(";2026-12;300,00;0\r\n");
  });
});

describe("Eksport dla biura rachunkowego (etap 3b)", () => {
  it("księgowość pobiera miesiąc jako ZIP z plikami CSV i dokumentami; kierowniczka nie może", async () => {
    await seedMonth();
    fakeCore.resetAuditEntries();

    const response = await raw(accountingExportRoute.GET, "/exports/accounting?month=2026-12", ewaToken);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toContain("fynrafinance-2026-12.zip");
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(["dokumenty/W-0001 Orlen S.A.pdf", "przychody.csv", "wydatki.csv"]);

    const expenses = strFromU8(files["wydatki.csv"]!).split("\r\n");
    expect(expenses).toHaveLength(3);
    expect(expenses[0]).toContain(";Numer dokumentu;Numer KSeF;");
    expect(expenses[1]).toContain(`1;W-0001;2026-12-07;;;Orlen S.A.;;${krakowId};Materiały biurowe;;`);
    expect(expenses[1]).toContain(
      ";Jan Kowalski;Zaakceptowany;PLN;200,00;23%;46,00;246,00;;;;200,00;46,00;246,00;Anna Nowak;",
    );
    const incomes = strFromU8(files["przychody.csv"]!);
    expect(incomes).toContain(";'=Beta sp. z o.o.;");
    expect(incomes.split("\r\n").filter(Boolean)).toHaveLength(4);

    expect(fakeCore.auditEntries()).toEqual([
      expect.objectContaining({
        action: "fynrafinance.accounting_export.created",
        actorAccountId: ewa.accountId,
        metadata: expect.objectContaining({ month: "2026-12", expensesCount: 1, incomesCount: 3, documentsCount: 1 }),
      }),
    ]);

    const settledOnly = await raw(
      accountingExportRoute.GET,
      "/exports/accounting?month=2026-12&settledOnly=true",
      ewaToken,
    );
    const settledFiles = unzipSync(new Uint8Array(await settledOnly.arrayBuffer()));
    expect(strFromU8(settledFiles["wydatki.csv"]!).split("\r\n").filter(Boolean)).toHaveLength(1);

    const anna = await call(accountingExportRoute.GET, "/exports/accounting?month=2026-12", { token: annaToken });
    expect(anna.status).toBe(403);
    expect(anna.body.error.code).toBe("PERMISSION_DENIED");
  });
});
