/**
 * Tryb wsparcia (ADR-0119): operator Monorise ogląda finanse firmy za zgodą Ownera, bez szkiców, plików i eksportów.
 * Pełna droga na prawdziwych trasach: logowanie, sesja w PostgreSQL, odczyt z wpisem w dzienniku firmy i odmowa każdej
 * zmiany. Core udaje `createFakeCore`.
 *
 * Wymaga uruchomionej bazy testowej PostgreSQL (`pnpm db:up && pnpm db:migrate`).
 */
import { checkSupportMode, createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import {
  ensureDefaultExpenseCategories,
  ensureDefaultIncomeCategories,
  uuidv7,
  withUser,
  type Actor,
} from "@fynrafinance/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import * as callback from "@/app/api/auth/callback/route";
import * as signIn from "@/app/api/auth/sign-in/route";
import { config } from "@/server/config";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { invalidateDirectoryCache } from "@/server/core-directory";
import { CORE_AUDIT_WRITE_SCOPE, CORE_MACHINE_SCOPES, CORE_PERMISSIONS_REGISTER_SCOPE } from "@/server/core-machine";
import { registerWithCore } from "@/server/core-registration";
import { deleteCompanyData } from "@/server/data-deletions";
import { getDb } from "@/server/db";
import { buildExpenseDocumentStorageKey } from "@/server/document-helpers";
import { setFileStorageForTests } from "@/server/file-storage";
import { invalidatePermissionCache } from "@/server/permissions";
import { ROUTE_LIST, ROUTES, SUPPORT_ROUTES } from "@/server/routes";
import { dispatchNextRoute } from "./helpers/api-routes";

const API = "http://fynra.localhost:3700";
const FAKE_CORE_URL = "http://core.support.test";
const CLIENT_SECRET = "sekret-klienta-tylko-do-testow";

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
/** Firma, w której nikt jeszcze nie otworzył FynraFinance, więc nie ma nawet domyślnych kategorii. */
let beta: FakeOrganizationBuilder;
let jan: Actor & { employeeId: string };
let ids: { expense: string; draft: string; income: string; budget: string };
/** Firmy z tych testów, także założone przez `checkSupportMode`, żeby usunąć tylko ich sesje. */
let organizationSpy: MockInstance<FakeCore["organization"]>;

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

async function handler(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/auth/sign-in") return signIn.GET(request);
  if (pathname === "/api/auth/callback") return callback.GET(request);
  return dispatchNextRoute(request);
}

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((header) => header.split(";")[0] ?? "")
    .filter((pair) => !pair.endsWith("="))
    .join("; ");

/** Zwykłe logowanie produktu, które w Core kończy operator z ważnym wejściem. */
async function signInAsOperator(entryId: string): Promise<string> {
  const started = await handler(new Request(`${API}/api/auth/sign-in`));
  const callbackUrl = fakeCore.approveSupportSignIn(entryId, started.headers.get("location") ?? "");
  return cookiesOf(await handler(new Request(callbackUrl, { headers: { cookie: cookiesOf(started) } })));
}

async function enterAsOperator(organization = acme) {
  const grant = fakeCore.grantSupportAccess(organization.id, { products: ["fynrafinance"], durationHours: 48 });
  const entry = fakeCore.enterSupport(grant.id, { product: "fynrafinance" });
  const cookie = await signInAsOperator(entry.id);
  const { origin, host } = new URL(config.appUrl);
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await handler(
      new Request(`${origin}${path}`, {
        method,
        headers: { cookie, origin, host, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- w testach czytamy odpowiedzi API swobodnie
    const { data, error } = (await response.json()) as { data: any; error: any };
    return { status: response.status, data, error };
  };
  return { grant, entry, send };
}

const lineOf = (netAmount: bigint) => ({
  id: uuidv7(),
  position: 1,
  netAmount,
  vatRate: "RATE_23" as const,
  vatAmount: (netAmount * 23n) / 100n,
  grossAmount: (netAmount * 123n) / 100n,
  netAmountPln: netAmount,
  vatAmountPln: (netAmount * 23n) / 100n,
  grossAmountPln: (netAmount * 123n) / 100n,
});

/** Złożony wydatek Jana z fakturą, jego szkic, przychód i budżet oddziału Kraków. */
async function addRecords(unitId: string): Promise<void> {
  const { organizationId, accountId, employeeId } = jan;
  ids = { expense: uuidv7(), draft: uuidv7(), income: uuidv7(), budget: uuidv7() };
  await withUser(getDb(), jan, async (tx) => {
    await ensureDefaultExpenseCategories(tx, organizationId);
    await ensureDefaultIncomeCategories(tx, organizationId);
    const { id: categoryId } = await tx.expenseCategory.findFirstOrThrow({ orderBy: { position: "asc" } });
    const { id: incomeCategoryId } = await tx.incomeCategory.findFirstOrThrow({ orderBy: { position: "asc" } });
    const expense = { organizationId, accountId, employeeId, unitId, categoryId, documentDate: day("2026-12-07") };
    await tx.expense.create({
      data: {
        ...expense,
        id: ids.expense,
        merchantName: "Hurtownia Folia",
        status: "SUBMITTED",
        submittedAt: day("2026-12-08"),
        lines: { create: lineOf(100_000n) },
        events: { create: { id: uuidv7(), actorAccountId: accountId, type: "SUBMITTED" } },
      },
    });
    const documentId = uuidv7();
    await tx.expenseDocument.create({
      data: {
        id: documentId,
        organizationId,
        expenseId: ids.expense,
        fileName: "faktura.pdf",
        contentType: "application/pdf",
        sizeBytes: 1200,
        sha256: "a".repeat(64),
        storageKey: buildExpenseDocumentStorageKey({ organizationId, expenseId: ids.expense, documentId }),
        uploadedByAccountId: accountId,
      },
    });
    await tx.expense.create({
      data: { ...expense, id: ids.draft, merchantName: "Szkic Jana", lines: { create: lineOf(5_000n) } },
    });
    await tx.income.create({
      data: {
        id: ids.income,
        organizationId,
        unitId,
        categoryId: incomeCategoryId,
        customerName: "Klient Testowy",
        documentDate: day("2026-12-10"),
        createdByAccountId: accountId,
        updatedByAccountId: accountId,
        lines: { create: lineOf(300_000n) },
      },
    });
    await tx.budget.create({
      data: {
        id: ids.budget,
        organizationId,
        unitId,
        categoryId,
        period: "MONTH",
        periodStart: day("2026-12-01"),
        amount: 500_000n,
        createdByAccountId: accountId,
        updatedByAccountId: accountId,
      },
    });
  });
}

const countCategories = (organizationId: string) =>
  withUser(
    getDb(),
    { organizationId, accountId: uuidv7() },
    async (tx) => (await tx.expenseCategory.count()) + (await tx.incomeCategory.count()),
  );

const VIEWS = SUPPORT_ROUTES.filter(({ path }) => path !== ROUTES.getMe.path);

const CLOSED_ROUTES = ROUTE_LIST.filter(
  (route) => route.method === "GET" && route.path !== ROUTES.getHealth.path && !SUPPORT_ROUTES.includes(route),
);

const QUERIES: Readonly<Record<string, string>> = {
  // Aplikacja pyta tak w widoku „Wydatki”; bez `scope` lista ma tylko własne wydatki
  [ROUTES.listExpenses.path]: "?scope=all",
  [ROUTES.listBudgets.path]: "?year=2026",
  [ROUTES.getReportSummary.path]: "?period=MONTH&periodStart=2026-12-01",
};

/** Adres trasy z prawdziwymi identyfikatorami, np. wydatku Jana. */
function urlOf(path: string): string {
  const id = path.includes("/incomes/") ? ids.income : path.includes("/budgets/") ? ids.budget : ids.expense;
  return path.replace("{id}", id).replace(/\{\w+\}/g, () => uuidv7()) + (QUERIES[path] ?? "");
}

beforeAll(async () => {
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  delete process.env.FYNRAFINANCE_CORE_JWKS;
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    products: [
      {
        key: "fynrafinance",
        clientId: "fynrafinance-web",
        clientSecret: CLIENT_SECRET,
        scopes: [CORE_PERMISSIONS_REGISTER_SCOPE, CORE_AUDIT_WRITE_SCOPE, ...CORE_MACHINE_SCOPES.split(" ")],
      },
    ],
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeCore.fetch as typeof fetch);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // Prawdziwy manifest: operator dostaje tylko uprawnienia z `support: true`
  await registerWithCore({
    coreAuthUrl: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    clientId: "fynrafinance-web",
    clientSecret: CLIENT_SECRET,
    fetch: fakeCore.fetch,
  });
  organizationSpy = vi.spyOn(fakeCore, "organization");

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("fynrafinance");
  acme.addEmployee({ firstName: "Anna", lastName: "Nowak", isOwner: true, products: ["fynrafinance"] });
  const krakow = acme.addUnit({ name: "Oddział Kraków", type: "BRANCH" });
  const { accountId, employeeId } = acme.addEmployee({
    firstName: "Jan",
    lastName: "Kowalski",
    products: ["fynrafinance"],
    unitIds: [krakow.id],
  });
  jan = { organizationId: acme.id, accountId, employeeId };
  await addRecords(krakow.id);

  beta = fakeCore.organization({ name: "Beta", domain: "beta.test" });
  beta.grantEntitlement("fynrafinance");
  beta.addEmployee({ firstName: "Ola", lastName: "Zielińska", isOwner: true, products: ["fynrafinance"] });
});

beforeEach(() => {
  // Jedna awaria dziennika ma dojść do produktu, a nie zniknąć w ponowieniu
  setCoreRetryForTests(false);
  invalidatePermissionCache();
  invalidateDirectoryCache();
  resetMachineCoreTokenCache();
});

afterAll(async () => {
  // Test nie wgrywa plików, więc sprzątanie nie potrzebuje magazynu S3
  const refuse = () => Promise.reject(new Error("Ten test nie używa magazynu plików"));
  setFileStorageForTests({
    putObject: refuse,
    getObject: refuse,
    deleteObject: refuse,
    listObjects: async () => ({ keys: [] }),
  });
  await deleteCompanyData(getDb(), { organizationId: acme.id, requestId: uuidv7() });
  setFileStorageForTests();
  const organizationIds = organizationSpy.mock.results.map(({ value }) => (value as FakeOrganizationBuilder).id);
  await getDb().session.deleteMany({ where: { organizationId: { in: organizationIds } } });
  setCoreRetryForTests();
  vi.restoreAllMocks();
});

describe("tryb wsparcia w FynraFinance", () => {
  it("spełnia kontrakt: sam odczyt, dziennik przed danymi i odmowa tokenu w nagłówku", async () => {
    const changes = ROUTE_LIST.filter(({ method }) => method !== "GET");
    const result = await checkSupportMode({
      productKey: "fynrafinance",
      audience: API,
      baseUrl: API,
      fakeCore,
      handler,
      // Pozostałe odczyty odpowiadają 403 bez wpisu w dzienniku; sprawdza je osobny test niżej
      routes: [...SUPPORT_ROUTES, ...changes].map(({ method, path }) => ({ method, path: urlOf(path) })),
      support: { skip: [ROUTES.getMe.path] },
    });
    expect(result).toEqual({ passed: true, violations: [] });
  });

  it("`/me` pokazuje firmę, termin i sam podgląd", async () => {
    const { entry, send } = await enterAsOperator();
    const { status, data } = await send("GET", ROUTES.getMe.path);
    expect(status).toBe(200);
    // Zgoda trwa 48 godzin, ale jedno wejście kończy się po 12 godzinach. Token zna termin co do sekundy
    const accessUntil = Date.parse(entry.enteredAt) + 12 * 60 * 60_000;
    const expiresAt = new Date(Math.floor(accessUntil / 1000) * 1000).toISOString();
    expect(data).toMatchObject({
      account: { email: null },
      employee: { fullName: "Zespół Monorise" },
      organization: { id: acme.id, name: "Acme" },
      apps: { products: [], portal: false },
      support: { expiresAt },
    });
    const allowed = Object.entries(data.capabilities).flatMap(([name, value]) => (value === true ? [name] : []));
    expect(allowed).toEqual(["hasProductAccess", "readExpenses", "readBudgets", "readReports"]);
  });

  it("otwiera każdy dozwolony widok, a Owner widzi go w dzienniku firmy", async () => {
    const { grant, send } = await enterAsOperator();
    const answers: string[] = [];
    for (const { path } of VIEWS) {
      const { status, error } = await send("GET", urlOf(path));
      answers.push(`${status} ${path}${error ? ` ${error.message}` : ""}`);
    }
    expect(answers).toEqual(VIEWS.map(({ path }) => `200 ${path}`));

    const entries = fakeCore.auditEntries().filter(({ supportAccessGrantId }) => supportAccessGrantId === grant.id);
    expect(entries.map(({ action, actorType, resourceId }) => `${action} ${actorType} ${resourceId}`)).toEqual(
      VIEWS.map(({ path }) => `fynrafinance.support.viewed OPERATOR ${path}`),
    );
  });

  it("pokazuje złożony wydatek Jana bez żadnych działań, a jego szkicu nie", async () => {
    const { send } = await enterAsOperator();
    const list = await send("GET", urlOf(ROUTES.listExpenses.path));
    expect(list.data.map(({ id }: { id: string }) => id)).toEqual([ids.expense]);
    const { data } = await send("GET", `/api/v1/expenses/${ids.expense}`);
    expect(data).toMatchObject({ authorName: "Jan Kowalski", unitName: "Oddział Kraków", netAmount: 100_000 });
    const actions = Object.entries(data).flatMap(([name, value]) => (/^can[A-Z]/.test(name) ? [value] : []));
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.every((allowed) => allowed === false)).toBe(true);

    expect((await send("GET", `/api/v1/expenses/${ids.draft}`)).status).toBe(404);
    expect((await send("GET", "/api/v1/expenses?scope=all&status=DRAFT")).data).toEqual([]);
  });

  it("w firmie bez kategorii pokazuje pustą listę i niczego nie zakłada", async () => {
    const { send } = await enterAsOperator(beta);
    for (const { path } of [ROUTES.listExpenseCategories, ROUTES.listIncomeCategories]) {
      expect(await send("GET", path)).toEqual({ status: 200, data: [], error: null });
    }
    expect(await countCategories(beta.id)).toBe(0);
  });

  it("nie daje plików, eksportów ani skrzynki i nie zostawia po nich wpisu", async () => {
    const { grant, send } = await enterAsOperator();
    expect(CLOSED_ROUTES).toEqual([
      ROUTES.listProjects,
      ROUTES.downloadExpenseDocument,
      ROUTES.downloadIncomeDocument,
      ROUTES.listInbox,
      ROUTES.getInboxSummary,
      ROUTES.downloadReportSummaryCsv,
      ROUTES.getLaborCostReport,
      ROUTES.exportAccountingMonth,
      ROUTES.getCompanySettings,
    ]);
    for (const { path } of CLOSED_ROUTES) {
      const { status, error } = await send("GET", urlOf(path));
      expect({ path, status, message: error?.message }).toEqual({
        path,
        status: 403,
        message: "Ten widok nie jest dostępny w trybie wsparcia",
      });
    }
    const entries = fakeCore.auditEntries().filter(({ supportAccessGrantId }) => supportAccessGrantId === grant.id);
    expect(entries).toEqual([]);
  });

  it("odmawia zmian z powodem, a po odwołaniu zgody nie zaczyna nowej sesji", async () => {
    const { grant, entry, send } = await enterAsOperator();
    const change = await send("POST", `/api/v1/expenses/${ids.expense}/approve`);
    expect(change).toMatchObject({ status: 403, error: { message: "Tryb wsparcia pozwala tylko oglądać dane" } });

    fakeCore.revokeSupportAccess(grant.id);
    expect(await signInAsOperator(entry.id)).toBe("");
  });
});
