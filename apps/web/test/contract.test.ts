/**
 * Testy zgodności FynraFinance z kontraktem produktu Monorise (ADR-0046, ADR-0075) za pomocą
 * `defineProductContractTests`, `checkAuthentication` i `checkProductAccess` z `@monorise-team/testing`
 * oraz kontrola spójności opisu OpenAPI 3.1.
 *
 * Testy działają bez bazy PostgreSQL i bez gniazd TCP (atrapa `createFakeCore` podpięta pod
 * `globalThis.fetch`; wszystkie odmowy uwierzytelnienia, dostępu do produktu i uprawnień
 * kończą się przed warstwą bazy danych).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  checkAuthentication,
  checkProductAccess,
  createFakeCore,
  defineProductContractTests,
  formatViolations,
  type FakeCore,
} from "@monorise-team/testing";
import { FYNRAFINANCE_PERMISSIONS } from "@fynrafinance/contracts";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as budgetById from "@/app/api/v1/budgets/[id]/route";
import * as budgets from "@/app/api/v1/budgets/route";
import * as exportsAccounting from "@/app/api/v1/exports/accounting/route";
import * as expenseCategoryById from "@/app/api/v1/expense-categories/[id]/route";
import * as expenseCategories from "@/app/api/v1/expense-categories/route";
import * as expenseApprove from "@/app/api/v1/expenses/[id]/approve/route";
import * as expenseBudgetImpact from "@/app/api/v1/expenses/[id]/budget-impact/route";
import * as expenseDocumentById from "@/app/api/v1/expenses/[id]/documents/[documentId]/route";
import * as expenseDocuments from "@/app/api/v1/expenses/[id]/documents/route";
import * as expenseExchangeRate from "@/app/api/v1/expenses/[id]/exchange-rate/route";
import * as expenseReject from "@/app/api/v1/expenses/[id]/reject/route";
import * as expenseById from "@/app/api/v1/expenses/[id]/route";
import * as expenseSettle from "@/app/api/v1/expenses/[id]/settle/route";
import * as expenseSubmit from "@/app/api/v1/expenses/[id]/submit/route";
import * as expenseWithdraw from "@/app/api/v1/expenses/[id]/withdraw/route";
import * as expenses from "@/app/api/v1/expenses/route";
import * as health from "@/app/api/v1/health/route";
import * as inboxItemById from "@/app/api/v1/inbox/[id]/route";
import * as inboxReadAll from "@/app/api/v1/inbox/read-all/route";
import * as inbox from "@/app/api/v1/inbox/route";
import * as inboxSummary from "@/app/api/v1/inbox/summary/route";
import * as incomeCategoryById from "@/app/api/v1/income-categories/[id]/route";
import * as incomeCategories from "@/app/api/v1/income-categories/route";
import * as incomeDocumentById from "@/app/api/v1/incomes/[id]/documents/[documentId]/route";
import * as incomeDocuments from "@/app/api/v1/incomes/[id]/documents/route";
import * as incomeExchangeRate from "@/app/api/v1/incomes/[id]/exchange-rate/route";
import * as incomeById from "@/app/api/v1/incomes/[id]/route";
import * as incomes from "@/app/api/v1/incomes/route";
import * as me from "@/app/api/v1/me/route";
import * as reportSummaryCsv from "@/app/api/v1/reports/summary.csv/route";
import * as reportSummary from "@/app/api/v1/reports/summary/route";
import * as units from "@/app/api/v1/units/route";
import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { resetMachineCoreTokenCache } from "@/server/core";
import {
  CORE_AUDIT_WRITE_SCOPE,
  CORE_DIRECTORY_READ_SCOPE,
  CORE_EVENTS_READ_SCOPE,
  CORE_EVENTS_PUBLISH_SCOPE,
  CORE_NOTIFICATIONS_SEND_SCOPE,
  CORE_PERMISSIONS_READ_SCOPE,
  CORE_PERMISSIONS_REGISTER_SCOPE,
} from "@/server/core-machine";
import { buildOpenApiDocument, serializeOpenApiDocument } from "@/server/openapi";
import { assertPermission, invalidatePermissionCache } from "@/server/permissions";
import { ROUTE_LIST } from "@/server/routes";

const API = "http://fynra.localhost:3700";
const FAKE_CORE_URL = "http://core.contract.test";
const CLIENT_ID = "fynrafinance-web";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";
const API_ROUTES_DIR = resolve(import.meta.dirname, "../src/app/api/v1");
const COMMITTED_OPENAPI_PATH = resolve(import.meta.dirname, "../../../openapi/fynrafinance-api.json");

const DUMMY_UUID_1 = "019a0000-0000-7000-8000-000000000001";
const DUMMY_UUID_2 = "019a0000-0000-7000-8000-000000000002";

type AnyNextRouteHandler = (
  request: NextRequest,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

interface RoutePatternEntry {
  method: string;
  template: string;
  handler: AnyNextRouteHandler;
  regex: RegExp;
  paramNames: string[];
}

function compileTemplate(template: string): { regex: RegExp; paramNames: string[] } {
  const paramNames: string[] = [];
  const escaped = template.replace(/\{([^}]+)\}/g, (_match, name: string) => {
    paramNames.push(name);
    return "([^/]+)";
  });
  return { regex: new RegExp(`^${escaped}$`), paramNames };
}

function adapt<P>(
  fn: (request: NextRequest, context: { params: Promise<P> }) => Promise<Response>,
): AnyNextRouteHandler {
  return (request, context) => fn(request, context as unknown as { params: Promise<P> });
}

const ROUTE_HANDLERS: Readonly<Record<string, AnyNextRouteHandler>> = {
  "GET /api/v1/health": adapt(health.GET),
  "GET /api/v1/me": adapt(me.GET),
  "GET /api/v1/units": adapt(units.GET),
  "GET /api/v1/expense-categories": adapt(expenseCategories.GET),
  "POST /api/v1/expense-categories": adapt(expenseCategories.POST),
  "PATCH /api/v1/expense-categories/{id}": adapt(expenseCategoryById.PATCH),
  "DELETE /api/v1/expense-categories/{id}": adapt(expenseCategoryById.DELETE),
  "GET /api/v1/expenses": adapt(expenses.GET),
  "POST /api/v1/expenses": adapt(expenses.POST),
  "GET /api/v1/expenses/{id}": adapt(expenseById.GET),
  "PATCH /api/v1/expenses/{id}": adapt(expenseById.PATCH),
  "DELETE /api/v1/expenses/{id}": adapt(expenseById.DELETE),
  "POST /api/v1/expenses/{id}/submit": adapt(expenseSubmit.POST),
  "POST /api/v1/expenses/{id}/withdraw": adapt(expenseWithdraw.POST),
  "POST /api/v1/expenses/{id}/approve": adapt(expenseApprove.POST),
  "POST /api/v1/expenses/{id}/reject": adapt(expenseReject.POST),
  "POST /api/v1/expenses/{id}/settle": adapt(expenseSettle.POST),
  "PUT /api/v1/expenses/{id}/exchange-rate": adapt(expenseExchangeRate.PUT),
  "POST /api/v1/expenses/{id}/documents": adapt(expenseDocuments.POST),
  "GET /api/v1/expenses/{id}/documents/{documentId}": adapt(expenseDocumentById.GET),
  "DELETE /api/v1/expenses/{id}/documents/{documentId}": adapt(expenseDocumentById.DELETE),
  "GET /api/v1/expenses/{id}/budget-impact": adapt(expenseBudgetImpact.GET),
  "GET /api/v1/income-categories": adapt(incomeCategories.GET),
  "POST /api/v1/income-categories": adapt(incomeCategories.POST),
  "PATCH /api/v1/income-categories/{id}": adapt(incomeCategoryById.PATCH),
  "DELETE /api/v1/income-categories/{id}": adapt(incomeCategoryById.DELETE),
  "GET /api/v1/incomes": adapt(incomes.GET),
  "POST /api/v1/incomes": adapt(incomes.POST),
  "GET /api/v1/incomes/{id}": adapt(incomeById.GET),
  "PATCH /api/v1/incomes/{id}": adapt(incomeById.PATCH),
  "DELETE /api/v1/incomes/{id}": adapt(incomeById.DELETE),
  "PUT /api/v1/incomes/{id}/exchange-rate": adapt(incomeExchangeRate.PUT),
  "POST /api/v1/incomes/{id}/documents": adapt(incomeDocuments.POST),
  "GET /api/v1/incomes/{id}/documents/{documentId}": adapt(incomeDocumentById.GET),
  "DELETE /api/v1/incomes/{id}/documents/{documentId}": adapt(incomeDocumentById.DELETE),
  "GET /api/v1/budgets": adapt(budgets.GET),
  "POST /api/v1/budgets": adapt(budgets.POST),
  "GET /api/v1/budgets/{id}": adapt(budgetById.GET),
  "PATCH /api/v1/budgets/{id}": adapt(budgetById.PATCH),
  "DELETE /api/v1/budgets/{id}": adapt(budgetById.DELETE),
  "GET /api/v1/inbox": adapt(inbox.GET),
  "GET /api/v1/inbox/summary": adapt(inboxSummary.GET),
  "PATCH /api/v1/inbox/{id}": adapt(inboxItemById.PATCH),
  "POST /api/v1/inbox/read-all": adapt(inboxReadAll.POST),
  "GET /api/v1/reports/summary": adapt(reportSummary.GET),
  "GET /api/v1/reports/summary.csv": adapt(reportSummaryCsv.GET),
  "GET /api/v1/exports/accounting": adapt(exportsAccounting.GET),
};

const COMPILED_ROUTES: RoutePatternEntry[] = Object.entries(ROUTE_HANDLERS)
  .sort(([a], [b]) => (a.includes("{") ? 1 : 0) - (b.includes("{") ? 1 : 0))
  .map(([key, handler]) => {
    const [method, template] = key.split(" ") as [string, string];
    const { regex, paramNames } = compileTemplate(template);
    return { method, template, handler, regex, paramNames };
  });

async function dispatch(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  for (const entry of COMPILED_ROUTES) {
    if (entry.method !== method) continue;
    const match = entry.regex.exec(url.pathname);
    if (!match) continue;
    const params: Record<string, string> = {};
    for (let i = 0; i < entry.paramNames.length; i++) {
      params[entry.paramNames[i]!] = decodeURIComponent(match[i + 1]!);
    }
    const body = method === "GET" || method === "HEAD" ? undefined : await request.text();
    const nextRequest = new NextRequest(request.url, {
      method,
      headers: request.headers,
      ...(body !== undefined && body.length > 0 ? { body } : {}),
    });
    return entry.handler(nextRequest, { params: Promise.resolve(params) });
  }

  return new Response(
    JSON.stringify({
      data: null,
      meta: { requestId: "req_dispatch_404" },
      error: { code: "NOT_FOUND", message: `Nieznana trasa API: ${method} ${url.pathname}`, details: [] },
    }),
    { status: 404, headers: { "content-type": "application/json" } },
  );
}

function listRoutePathsOnDisk(dir: string, prefix = "/api/v1"): string[] {
  const paths: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const openApiSegment = entry.name.replace(/^\[(.+)\]$/, "{$1}");
      paths.push(...listRoutePathsOnDisk(full, `${prefix}/${openApiSegment}`));
    } else if (entry.isFile() && entry.name === "route.ts") {
      paths.push(prefix);
    }
  }
  return paths.sort();
}

function collectSchemaRefs(value: unknown, refs: Set<string>): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectSchemaRefs(item, refs);
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (key === "$ref" && typeof entry === "string") {
      refs.add(entry);
    } else {
      collectSchemaRefs(entry, refs);
    }
  }
}

let fakeCore: FakeCore;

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
        ],
      },
    ],
  });
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  delete process.env.FYNRAFINANCE_CORE_JWKS;
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeCore.fetch as typeof fetch);
});

beforeEach(() => {
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  invalidatePermissionCache();
  resetMachineCoreTokenCache();
});

afterAll(() => {
  vi.restoreAllMocks();
});

await defineProductContractTests({
  productKey: "fynrafinance",
  baseUrl: API,
  audience: API,
  fakeCore: () => fakeCore,
  handler: dispatch,
  routes: [
    // Trasa BFF `/me` zwraca profil i capabilities nawet przed włączeniem FynraFinance i nie wymaga osobnego uprawnienia
    { method: "GET", path: "/api/v1/me", skipPermissionCheck: true, skipProductAccessCheck: true },
    { method: "GET", path: "/api/v1/units" },
    { method: "GET", path: "/api/v1/expense-categories", skipPermissionCheck: true },
    { method: "POST", path: "/api/v1/expense-categories", body: { name: "Kategoria" } },
    { method: "PATCH", path: `/api/v1/expense-categories/${DUMMY_UUID_1}`, body: { name: "Zmieniona" } },
    { method: "DELETE", path: `/api/v1/expense-categories/${DUMMY_UUID_1}` },
    { method: "GET", path: "/api/v1/expenses", skipPermissionCheck: true },
    { method: "POST", path: "/api/v1/expenses", body: {} },
    { method: "GET", path: `/api/v1/expenses/${DUMMY_UUID_1}`, skipPermissionCheck: true },
    {
      method: "PATCH",
      path: `/api/v1/expenses/${DUMMY_UUID_1}`,
      body: { merchantName: "Acme" },
      skipPermissionCheck: true,
    },
    { method: "DELETE", path: `/api/v1/expenses/${DUMMY_UUID_1}`, skipPermissionCheck: true },
    { method: "POST", path: `/api/v1/expenses/${DUMMY_UUID_1}/submit`, skipPermissionCheck: true },
    { method: "POST", path: `/api/v1/expenses/${DUMMY_UUID_1}/withdraw`, skipPermissionCheck: true },
    { method: "POST", path: `/api/v1/expenses/${DUMMY_UUID_1}/approve`, skipPermissionCheck: true },
    {
      method: "POST",
      path: `/api/v1/expenses/${DUMMY_UUID_1}/reject`,
      body: { reason: "Brak" },
      skipPermissionCheck: true,
    },
    { method: "POST", path: `/api/v1/expenses/${DUMMY_UUID_1}/settle`, skipPermissionCheck: true },
    {
      method: "PUT",
      path: `/api/v1/expenses/${DUMMY_UUID_1}/exchange-rate`,
      body: { rate: "4.3000", date: "2026-12-04" },
      skipPermissionCheck: true,
    },
    { method: "POST", path: `/api/v1/expenses/${DUMMY_UUID_1}/documents`, skipPermissionCheck: true },
    {
      method: "GET",
      path: `/api/v1/expenses/${DUMMY_UUID_1}/documents/${DUMMY_UUID_2}`,
      skipPermissionCheck: true,
    },
    {
      method: "DELETE",
      path: `/api/v1/expenses/${DUMMY_UUID_1}/documents/${DUMMY_UUID_2}`,
      skipPermissionCheck: true,
    },
    // Karty przychodów, budżetów i wpływ na budżet: bez prawa odczytu `404 NOT_FOUND` (bez ujawniania istnienia)
    { method: "GET", path: `/api/v1/expenses/${DUMMY_UUID_1}/budget-impact`, skipPermissionCheck: true },
    { method: "GET", path: "/api/v1/income-categories", skipPermissionCheck: true },
    { method: "POST", path: "/api/v1/income-categories", body: { name: "Kategoria" } },
    { method: "PATCH", path: `/api/v1/income-categories/${DUMMY_UUID_1}`, body: { name: "Zmieniona" } },
    { method: "DELETE", path: `/api/v1/income-categories/${DUMMY_UUID_1}` },
    { method: "GET", path: "/api/v1/incomes" },
    { method: "POST", path: "/api/v1/incomes", body: {} },
    { method: "GET", path: `/api/v1/incomes/${DUMMY_UUID_1}`, skipPermissionCheck: true },
    {
      method: "PATCH",
      path: `/api/v1/incomes/${DUMMY_UUID_1}`,
      body: { customerName: "Acme" },
      skipPermissionCheck: true,
    },
    { method: "DELETE", path: `/api/v1/incomes/${DUMMY_UUID_1}`, skipPermissionCheck: true },
    {
      method: "PUT",
      path: `/api/v1/incomes/${DUMMY_UUID_1}/exchange-rate`,
      body: { rate: "4.3000", date: "2026-12-04" },
      skipPermissionCheck: true,
    },
    { method: "POST", path: `/api/v1/incomes/${DUMMY_UUID_1}/documents`, skipPermissionCheck: true },
    {
      method: "GET",
      path: `/api/v1/incomes/${DUMMY_UUID_1}/documents/${DUMMY_UUID_2}`,
      skipPermissionCheck: true,
    },
    {
      method: "DELETE",
      path: `/api/v1/incomes/${DUMMY_UUID_1}/documents/${DUMMY_UUID_2}`,
      skipPermissionCheck: true,
    },
    { method: "GET", path: "/api/v1/budgets?year=2026" },
    { method: "POST", path: "/api/v1/budgets", body: {} },
    { method: "GET", path: `/api/v1/budgets/${DUMMY_UUID_1}`, skipPermissionCheck: true },
    { method: "PATCH", path: `/api/v1/budgets/${DUMMY_UUID_1}`, body: { amount: 1000 }, skipPermissionCheck: true },
    { method: "DELETE", path: `/api/v1/budgets/${DUMMY_UUID_1}`, skipPermissionCheck: true },
    // Skrzynka jest osobista: wymaga tylko dostępu do FynraFinance
    { method: "GET", path: "/api/v1/inbox", skipPermissionCheck: true },
    { method: "GET", path: "/api/v1/inbox/summary", skipPermissionCheck: true },
    { method: "PATCH", path: `/api/v1/inbox/${DUMMY_UUID_1}`, body: { read: true }, skipPermissionCheck: true },
    { method: "POST", path: "/api/v1/inbox/read-all", skipPermissionCheck: true },
    { method: "GET", path: "/api/v1/reports/summary?period=MONTH&periodStart=2027-01-01" },
    { method: "GET", path: "/api/v1/reports/summary.csv?period=MONTH&periodStart=2027-01-01" },
    { method: "GET", path: "/api/v1/exports/accounting?month=2027-01" },
  ],
  openApi: () => buildOpenApiDocument(),
  openApiOptions: {
    rawResponseOperations: [
      "downloadExpenseDocument",
      "downloadIncomeDocument",
      "downloadReportSummaryCsv",
      "exportAccountingMonth",
    ],
    nonPaginatedOperations: ["listExpenseCategories", "listIncomeCategories", "listBudgets", "getExpenseBudgetImpact"],
  },
});

describe("Kontrakt warstwy route() + requireUser() + assertPermission()", () => {
  const probeHandlers: Readonly<Record<string, AnyNextRouteHandler>> = {
    "GET /api/v1/_contract-probe": route(async ({ request }) => {
      const caller = await requireUser(request);
      await assertPermission(caller, FYNRAFINANCE_PERMISSIONS.keys["expenses.read"]);
      return { ok: true };
    }),
  };

  it("odrzuca brak tokenu, błędne tokeny (401) i brak uprawnienia (403 PERMISSION_DENIED)", async () => {
    const result = await checkAuthentication({
      productKey: "fynrafinance",
      baseUrl: API,
      audience: API,
      fakeCore,
      handler: (request) => {
        const nextRequest = new NextRequest(request.url, { method: request.method, headers: request.headers });
        return probeHandlers["GET /api/v1/_contract-probe"]!(nextRequest, { params: Promise.resolve({}) });
      },
      routes: [{ method: "GET", path: "/api/v1/_contract-probe" }],
    });
    expect(result.passed, formatViolations(result.violations)).toBe(true);
  });

  it("odrzuca firmę bez Entitlement i konto bez AppAccess (403 PRODUCT_ACCESS_REQUIRED)", async () => {
    const result = await checkProductAccess({
      productKey: "fynrafinance",
      baseUrl: API,
      audience: API,
      fakeCore,
      handler: (request) => {
        const nextRequest = new NextRequest(request.url, { method: request.method, headers: request.headers });
        return probeHandlers["GET /api/v1/_contract-probe"]!(nextRequest, { params: Promise.resolve({}) });
      },
      routes: [{ method: "GET", path: "/api/v1/_contract-probe" }],
    });
    expect(result.passed, formatViolations(result.violations)).toBe(true);
  });
});

describe("OpenAPI FynraFinance API", () => {
  it("pokrywa dokładnie wszystkie pliki route.ts pod /api/v1 i wszystkie trasy w katalogu", () => {
    const document = buildOpenApiDocument();
    const diskPaths = listRoutePathsOnDisk(API_ROUTES_DIR);
    const openApiPaths = Object.keys(document.paths).sort();
    expect(openApiPaths).toEqual(diskPaths);

    const catalogOps = ROUTE_LIST.map((route) => `${route.method} ${route.path}`).sort();
    const dispatchedOps = Object.keys(ROUTE_HANDLERS).sort();
    expect(catalogOps).toEqual(dispatchedOps);
  });

  it("deklaruje schematy bezpieczeństwa bearerAuth i sessionCookie", () => {
    const document = buildOpenApiDocument();
    expect(Object.keys(document.components.securitySchemes).sort()).toEqual(["bearerAuth", "sessionCookie"]);
    expect(document.paths["/api/v1/health"]?.get?.security).toBeUndefined();
    expect(document.paths["/api/v1/me"]?.get?.security).toEqual([{ sessionCookie: [] }]);
    expect(document.paths["/api/v1/units"]?.get?.security).toEqual([{ sessionCookie: [] }]);
  });

  it("nie ma zerwanych ani nieużywanych schematów w components.schemas i zgadza się z openapi/fynrafinance-api.json", () => {
    const document = buildOpenApiDocument();
    const schemaNames = new Set(Object.keys(document.components.schemas));
    const usedRefs = new Set<string>();
    collectSchemaRefs(document.paths, usedRefs);
    collectSchemaRefs(document.components.schemas, usedRefs);

    for (const ref of usedRefs) {
      expect(ref.startsWith("#/components/schemas/")).toBe(true);
      expect(schemaNames.has(ref.slice("#/components/schemas/".length)), `Brakujący schemat ${ref}`).toBe(true);
    }
    for (const name of schemaNames) {
      expect(usedRefs.has(`#/components/schemas/${name}`), `Nieużywany schemat ${name}`).toBe(true);
    }

    const committed = readFileSync(COMMITTED_OPENAPI_PATH, "utf8");
    expect(JSON.parse(committed)).toEqual(document);
    expect(committed).toBe(serializeOpenApiDocument(document));
    expect(serializeOpenApiDocument(buildOpenApiDocument())).toBe(committed);
  });
});
