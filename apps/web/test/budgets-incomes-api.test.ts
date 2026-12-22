/**
 * Testy integracyjne etapu 2b+2c: przychody z wpisem w dzienniku Core, budżety z progami 80% i 100%,
 * skrzynka i e-maile o budżetach. Prawdziwy PostgreSQL z RLS i atrapa `createFakeCore`.
 */
import { FYNRAFINANCE_PERMISSIONS } from "@fynrafinance/contracts";
import {
  createFakeCore,
  type CreatedEmployeeWithAccount,
  type FakeCore,
  type FakeOrganizationBuilder,
} from "@monorise-team/testing";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as budgetByIdRoute from "@/app/api/v1/budgets/[id]/route";
import * as budgetsRoute from "@/app/api/v1/budgets/route";
import * as expenseCategoriesRoute from "@/app/api/v1/expense-categories/route";
import * as approveRoute from "@/app/api/v1/expenses/[id]/approve/route";
import * as budgetImpactRoute from "@/app/api/v1/expenses/[id]/budget-impact/route";
import * as submitRoute from "@/app/api/v1/expenses/[id]/submit/route";
import * as expensesRoute from "@/app/api/v1/expenses/route";
import * as inboxByIdRoute from "@/app/api/v1/inbox/[id]/route";
import * as inboxRoute from "@/app/api/v1/inbox/route";
import * as inboxSummaryRoute from "@/app/api/v1/inbox/summary/route";
import * as incomeCategoriesRoute from "@/app/api/v1/income-categories/route";
import * as incomeDocumentsRoute from "@/app/api/v1/incomes/[id]/documents/route";
import * as incomeByIdRoute from "@/app/api/v1/incomes/[id]/route";
import * as incomesRoute from "@/app/api/v1/incomes/route";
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
  CORE_USAGE_REPORT_SCOPE,
} from "@/server/core-machine";
import { getDb } from "@/server/db";
import { invalidatePermissionCache } from "@/server/permissions";
import { resetStorageLimitForTests } from "@/server/storage-limit";

const API = "http://fynra.localhost:3700";
const BASE = `${API}/api/v1`;
const FAKE_CORE_URL = "http://core.budgets.test";
const FAKE_NBP_URL = "http://nbp.budgets.test";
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
const budgetMails = () => notifications.filter((entry) => entry.body.category === "fynrafinance.budgets");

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

/** Wydatek Jana złożony do akceptacji: netto PLN w groszach, data dokumentu w grudniu 2026. */
async function submitExpense(netAmount: number): Promise<string> {
  const categories = await call(expenseCategoriesRoute.GET, "/expense-categories", { token: janToken });
  const created = await call(expensesRoute.POST, "/expenses", {
    method: "POST",
    token: janToken,
    body: {
      unitId: krakowId,
      categoryId: categories.body.data[0].id,
      merchantName: "Hurtownia Folia",
      documentDate: "2026-12-07",
      lines: [{ netAmount, vatRate: "23" }],
    },
  });
  expect(created.status).toBe(201);
  const id: string = created.body.data.id;
  const submitted = await call(submitRoute.POST, `/expenses/${id}/submit`, { method: "POST", token: janToken }, { id });
  expect(submitted.status).toBe(200);
  return id;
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
          CORE_USAGE_REPORT_SCOPE,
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
  resetStorageLimitForTests();
  stubFetch();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  setCoreRetryForTests();
  await getDb().$disconnect();
});

describe("Przychody (etap 2b)", () => {
  it("księgowość dodaje, zmienia i usuwa przychód z wpisem w dzienniku Core; kierowniczka go widzi, pracownik nie", async () => {
    const categories = await call(incomeCategoriesRoute.GET, "/income-categories", { token: ewaToken });
    expect(categories.status).toBe(200);
    const categoryId: string = categories.body.data[0].id;

    const created = await call(incomesRoute.POST, "/incomes", {
      method: "POST",
      token: ewaToken,
      body: {
        unitId: krakowId,
        categoryId,
        customerName: "Globex sp. z o.o.",
        documentNumber: "FV/12/2026",
        documentDate: "2026-12-08",
        lines: [{ netAmount: 100000, vatRate: "23" }],
      },
    });
    expect(created.status).toBe(201);
    const incomeId: string = created.body.data.id;
    expect(created.body.data).toMatchObject({ grossAmount: 123000, grossAmountPln: 123000, canEdit: true });

    const annaList = await call(incomesRoute.GET, "/incomes?month=2026-12", { token: annaToken });
    expect(annaList.status).toBe(200);
    expect(annaList.body.data.map((item: { id: string }) => item.id)).toEqual([incomeId]);
    expect(annaList.body.data[0]).toMatchObject({ canEdit: false, canDelete: false });

    expect((await call(incomesRoute.GET, "/incomes", { token: janToken })).status).toBe(403);
    const annaEdit = await call(
      incomeByIdRoute.PATCH,
      `/incomes/${incomeId}`,
      { method: "PATCH", token: annaToken, body: { customerName: "Inna firma" } },
      { id: incomeId },
    );
    expect(annaEdit.status).toBe(403);

    const updated = await call(
      incomeByIdRoute.PATCH,
      `/incomes/${incomeId}`,
      { method: "PATCH", token: ewaToken, body: { lines: [{ netAmount: 50000, vatRate: "8" }] } },
      { id: incomeId },
    );
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ netAmount: 50000, vatAmount: 4000, grossAmountPln: 54000 });

    // Dokument przychodu też liczy się do wspólnego limitu miejsca firmy (K-22)
    fakeCore.setStorageLimit(acme.id, 4);
    const formData = new FormData();
    formData.append("file", new Blob(["%PDF-1.4\n%test\n"], { type: "application/pdf" }), "faktura.pdf");
    const refused = await incomeDocumentsRoute.POST(
      new NextRequest(`${BASE}/incomes/${incomeId}/documents`, {
        method: "POST",
        headers: { host: "fynra.localhost:3700", authorization: `Bearer ${ewaToken}` },
        body: formData,
      }),
      { params: Promise.resolve({ id: incomeId }) },
    );
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as TestEnvelope).error.code).toBe("STORAGE_QUOTA_EXCEEDED");

    const deleted = await call(
      incomeByIdRoute.DELETE,
      `/incomes/${incomeId}`,
      { method: "DELETE", token: ewaToken },
      { id: incomeId },
    );
    expect(deleted.status).toBe(204);
    const audit = fakeCore.auditEntries().filter((entry) => entry.organizationId === acme.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: "fynrafinance.income.deleted",
      resourceType: "income",
      resourceId: incomeId,
      actorAccountId: ewa.accountId,
      metadata: { unitId: krakowId, grossAmountPln: 54000 },
    });
    expect(JSON.stringify(audit[0]!.metadata)).not.toContain("Globex");
  });
});

describe("Budżety, progi i skrzynka (etap 2c)", () => {
  it("akceptacja przekraczająca 80% budżetu ostrzega kierowniczkę i autorkę budżetu, a próg wraca po zmianie kwoty", async () => {
    const createdBudget = await call(budgetsRoute.POST, "/budgets", {
      method: "POST",
      token: ewaToken,
      body: { unitId: krakowId, period: "MONTH", periodStart: "2026-12-01", amount: 100000 },
    });
    expect(createdBudget.status).toBe(201);
    const budgetId: string = createdBudget.body.data[0].id;

    const expenseId = await submitExpense(85000);
    const impact = await call(
      budgetImpactRoute.GET,
      `/expenses/${expenseId}/budget-impact`,
      { token: annaToken },
      { id: expenseId },
    );
    expect(impact.status).toBe(200);
    expect(impact.body.data).toEqual([
      expect.objectContaining({ budgetId, spentAmount: 0, pendingAmount: 85000, afterApprovalPercent: 85 }),
    ]);

    const approved = await call(
      approveRoute.POST,
      `/expenses/${expenseId}/approve`,
      { method: "POST", token: annaToken },
      { id: expenseId },
    );
    expect(approved.status).toBe(200);

    expect(
      budgetMails()
        .map((mail) => mail.body.recipientAccountId)
        .sort(),
    ).toEqual([anna.accountId, ewa.accountId].sort());
    expect(budgetMails()[0]!.body).toMatchObject({
      title: "Budżet wykorzystany w 80%",
      actionUrl: "http://fynrafinance.localhost:3700/#budzety",
    });
    expect(budgetMails()[0]!.body.body).toContain("grudzień 2026");

    const summary = await call(inboxSummaryRoute.GET, "/inbox/summary", { token: annaToken });
    expect(summary.body.data).toEqual({ unreadCount: 1 });
    const inbox = await call(inboxRoute.GET, "/inbox", { token: annaToken });
    expect(inbox.body.data).toHaveLength(1);
    expect(inbox.body.data[0].budgetAlert).toMatchObject({ budgetId, threshold: 80, spentAmount: 85000 });
    const itemId: string = inbox.body.data[0].id;

    // Cudzy wpis skrzynki jest niewidoczny (RLS)
    const janPatch = await call(
      inboxByIdRoute.PATCH,
      `/inbox/${itemId}`,
      { method: "PATCH", token: janToken, body: { read: true } },
      { id: itemId },
    );
    expect(janPatch.status).toBe(404);
    const annaRead = await call(
      inboxByIdRoute.PATCH,
      `/inbox/${itemId}`,
      { method: "PATCH", token: annaToken, body: { read: true } },
      { id: itemId },
    );
    expect(annaRead.status).toBe(200);
    expect(annaRead.body.data.readAt).not.toBeNull();

    const budgetView = await call(budgetByIdRoute.GET, `/budgets/${budgetId}`, { token: annaToken }, { id: budgetId });
    expect(budgetView.body.data).toMatchObject({ spentAmount: 85000, usedPercent: 85, canEdit: false });
    expect(budgetView.body.data.expenses).toEqual([expect.objectContaining({ id: expenseId, counted: true })]);

    // Podniesienie kwoty: 85 000 z 200 000 to 42%, więc próg 80% wraca do gotowości
    const raised = await call(
      budgetByIdRoute.PATCH,
      `/budgets/${budgetId}`,
      { method: "PATCH", token: ewaToken, body: { amount: 200000 } },
      { id: budgetId },
    );
    expect(raised.status).toBe(200);
    expect(budgetMails()).toHaveLength(2);

    // Ponowne obniżenie: nowe ostrzeżenie, tym razem od razu 100% (jedno powiadomienie na budżet)
    const lowered = await call(
      budgetByIdRoute.PATCH,
      `/budgets/${budgetId}`,
      { method: "PATCH", token: ewaToken, body: { amount: 80000 } },
      { id: budgetId },
    );
    expect(lowered.status).toBe(200);
    expect(budgetMails()).toHaveLength(4);
    expect(budgetMails()[2]!.body.title).toBe("Budżet wykorzystany w całości");
    expect((await call(inboxSummaryRoute.GET, "/inbox/summary", { token: annaToken })).body.data).toEqual({
      unreadCount: 1,
    });

    // Usunięcie budżetu usuwa jego ostrzeżenia także ze skrzynek innych osób
    const removed = await call(
      budgetByIdRoute.DELETE,
      `/budgets/${budgetId}`,
      { method: "DELETE", token: ewaToken },
      { id: budgetId },
    );
    expect(removed.status).toBe(204);
    expect((await call(inboxSummaryRoute.GET, "/inbox/summary", { token: annaToken })).body.data).toEqual({
      unreadCount: 0,
    });
  });

  it("odrzuca budżety bez uprawnień i powtórzony okres", async () => {
    const annaCreate = await call(budgetsRoute.POST, "/budgets", {
      method: "POST",
      token: annaToken,
      body: { unitId: krakowId, period: "MONTH", periodStart: "2026-12-01", amount: 100000 },
    });
    expect(annaCreate.status).toBe(403);
    expect((await call(budgetsRoute.GET, "/budgets?year=2026", { token: janToken })).status).toBe(403);

    const wrongStart = await call(budgetsRoute.POST, "/budgets", {
      method: "POST",
      token: ewaToken,
      body: { unitId: krakowId, period: "QUARTER", periodStart: "2026-02-01", amount: 100000 },
    });
    expect(wrongStart.status).toBe(422);

    const year = await call(budgetsRoute.POST, "/budgets", {
      method: "POST",
      token: ewaToken,
      body: { unitId: krakowId, period: "QUARTER", periodStart: "2026-01-01", amount: 300000, wholeYear: true },
    });
    expect(year.status).toBe(201);
    expect(year.body.data.map((budget: { periodLabel: string }) => budget.periodLabel)).toEqual([
      "I kwartał 2026",
      "II kwartał 2026",
      "III kwartał 2026",
      "IV kwartał 2026",
    ]);
    const duplicate = await call(budgetsRoute.POST, "/budgets", {
      method: "POST",
      token: ewaToken,
      body: { unitId: krakowId, period: "QUARTER", periodStart: "2026-07-01", amount: 100000 },
    });
    expect(duplicate.status).toBe(409);

    const annaList = await call(budgetsRoute.GET, "/budgets?year=2026", { token: annaToken });
    expect(annaList.status).toBe(200);
    expect(annaList.body.data).toHaveLength(4);
  });
});
