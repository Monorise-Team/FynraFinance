/**
 * Koszty pracy i rentowność projektów (K-19, ADR-0128) na prawdziwym PostgreSQL z RLS i atrapie `createFakeCore`:
 * odbiór projektów z KivoTasks i sum z HiraHR, projekt przy wydatku i przychodzie oraz raport.
 */
import type {
  Expense,
  ExpenseCategory,
  Income,
  LaborCostProjectRow,
  LaborCostReport,
  ProjectRef,
  ReportSummary,
} from "@fynrafinance/contracts";
import { FYNRAFINANCE_PERMISSIONS } from "@fynrafinance/contracts";
import { uuidv7, withOrganizationSystem } from "@fynrafinance/db";
import {
  hirahrLaborCostMonthPublished,
  hirahrLaborCostMonthResourceId,
  kivotasksProjectChanged,
  splitHirahrLaborCostMonth,
  type HirahrLaborCostMonth,
  type HirahrLaborCostProjectRow,
  type HirahrLaborCostUnitRow,
} from "@monorise-team/events";
import {
  createFakeCore,
  type CreatedEmployeeWithAccount,
  type FakeCore,
  type FakeOrganizationBuilder,
} from "@monorise-team/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { invalidateDirectoryCache } from "@/server/core-directory";
import { CORE_MACHINE_SCOPES, CORE_PERMISSIONS_REGISTER_SCOPE, CORE_USAGE_REPORT_SCOPE } from "@/server/core-machine";
import { getDb } from "@/server/db";
import { createCoreEventConsumer } from "@/server/event-feed";
import { setFileStorageForTests } from "@/server/file-storage";
import { invalidatePermissionCache } from "@/server/permissions";
import { resetStorageLimitForTests } from "@/server/storage-limit";
import { layoutUnitTree } from "@/server/unit-tree";
import { dispatchNextRoute } from "./helpers/api-routes";

const API = "http://fynra.localhost:3700";
const FAKE_CORE_URL = "http://core.labor-costs.test";
const NOTIFICATIONS_PATH = /^\/core\/v1\/organizations\/[^/]+\/notifications$/;
const KEYS = FYNRAFINANCE_PERMISSIONS.keys;
const QUARTER = "period=QUARTER&periodStart=2026-10-01";

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let krakowId: string;
let krakowSalesId: string;
let warehouseId: string;
let janToken: string;
let annaToken: string;
let ewaToken: string;
let marekToken: string;
let piotrToken: string;
let warehouseProjectId: string;
let clientProjectId: string;

const testFetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const request = input instanceof Request ? new Request(input.clone(), init) : new Request(input, init);
  if (request.method === "POST" && NOTIFICATIONS_PATH.test(new URL(request.url).pathname)) {
    return Response.json(
      { data: { id: crypto.randomUUID(), status: "QUEUED", skipReason: null }, meta: {}, error: null },
      { status: 202 },
    );
  }
  return fakeCore.fetch(input, init);
}) as typeof fetch;

async function api<T>(token: string, method: string, path: string, body?: unknown) {
  const json = body !== undefined && !(body instanceof FormData);
  const response = await dispatchNextRoute(
    new Request(`${API}/api/v1${path}`, {
      method,
      headers: {
        host: "fynra.localhost:3700",
        authorization: `Bearer ${token}`,
        ...(json ? { "content-type": "application/json" } : {}),
      },
      ...(body === undefined ? {} : { body: json ? JSON.stringify(body) : (body as FormData) }),
    }),
  );
  const text = await response.text();
  const parsed = (text ? JSON.parse(text) : { data: null, error: null }) as {
    data: T;
    error: { code: string; message: string; details?: { field: string }[] } | null;
  };
  return { status: response.status, data: parsed.data, error: parsed.error };
}

async function ok<T>(token: string, method: string, path: string, body?: unknown): Promise<T> {
  const response = await api<T>(token, method, path, body);
  expect(response.error, `${method} ${path}`).toBeNull();
  return response.data;
}

const deliver = (event: Parameters<ReturnType<typeof createCoreEventConsumer>["handle"]>[0]) =>
  createCoreEventConsumer(getDb()).handle(event);

async function sendProject(
  organizationId: string,
  project: { projectId: string; name: string; archived?: boolean },
  resourceVersion = 1,
): Promise<void> {
  await deliver(
    kivotasksProjectChanged.create({
      source: "kivotasks",
      organizationId,
      resourceType: "project",
      resourceId: project.projectId,
      resourceVersion,
      data: {
        projectId: project.projectId,
        name: project.name,
        status: "STARTED",
        archived: project.archived ?? false,
      },
    }),
  );
}

type UnitInput = Pick<HirahrLaborCostUnitRow, "unitId" | "amountMinor"> & Partial<HirahrLaborCostUnitRow>;
type ProjectInput = Pick<HirahrLaborCostProjectRow, "kind" | "amountMinor"> & Partial<HirahrLaborCostProjectRow>;

/** Miesiąc z HiraHR; łączna kwota wynika z jednostek, a reszta poza projektami uzupełnia projekty. */
function laborMonth(input: {
  month: string;
  revision?: number;
  missingCount?: number;
  units: UnitInput[];
  projects?: ProjectInput[];
}): HirahrLaborCostMonth {
  const amountMinor = input.units.reduce((sum, unit) => sum + unit.amountMinor, 0);
  const projects = input.projects ?? [];
  const outside = amountMinor - projects.reduce((sum, project) => sum + project.amountMinor, 0);
  return {
    month: input.month,
    revision: input.revision ?? 1,
    currency: "PLN",
    amountMinor,
    employeeCount: 9,
    missingCount: input.missingCount ?? 0,
    units: input.units.map((unit) => ({ employeeCount: 3, includesSmaller: false, ...unit })),
    projects: [
      ...projects,
      ...(outside > 0 ? [{ kind: "OUTSIDE_PROJECTS" as const, amountMinor: outside } satisfies ProjectInput] : []),
    ].map((project) => ({ projectId: null, minutes: 600, employeeCount: 3, includesSmaller: false, ...project })),
  };
}

function laborEvents(organizationId: string, month: HirahrLaborCostMonth) {
  return splitHirahrLaborCostMonth(month).map((part) =>
    hirahrLaborCostMonthPublished.create({
      source: "hirahr",
      organizationId,
      resourceType: "labor_cost_month",
      resourceId: hirahrLaborCostMonthResourceId(part.month, part.part),
      resourceVersion: part.revision,
      data: part,
    }),
  );
}

async function sendLaborMonth(organizationId: string, month: HirahrLaborCostMonth): Promise<void> {
  for (const event of laborEvents(organizationId, month)) await deliver(event);
}

const storedMonths = (organizationId: string) =>
  withOrganizationSystem(getDb(), organizationId, (tx) => tx.laborCostMonth.findMany({ orderBy: { month: "asc" } }));

/** Złożony wydatek Jana w Krakowie; zaakceptowany przez Annę, gdy `approve` nie jest `false`. */
async function addExpense(input: {
  netAmount: number;
  documentDate: string;
  projectId?: string;
  categoryId?: string;
  approve?: boolean;
}): Promise<string> {
  const categories = await ok<ExpenseCategory[]>(janToken, "GET", "/expense-categories");
  const { id } = await ok<Expense>(janToken, "POST", "/expenses", {
    unitId: krakowId,
    categoryId: input.categoryId ?? categories.find((category) => !category.laborCost)!.id,
    merchantName: "Hurtownia Folia",
    documentDate: input.documentDate,
    lines: [{ netAmount: input.netAmount, vatRate: "23" }],
  });
  const form = new FormData();
  form.append("file", new Blob(["%PDF-1.4\n%test\n"], { type: "application/pdf" }), "skan.pdf");
  await ok(janToken, "POST", `/expenses/${id}/documents`, form);
  await ok(janToken, "POST", `/expenses/${id}/submit`);
  if (input.approve !== false) await ok(annaToken, "POST", `/expenses/${id}/approve`);
  if (input.projectId) await ok(ewaToken, "PUT", `/expenses/${id}/project`, { projectId: input.projectId });
  return id;
}

async function addIncome(input: {
  unitId: string;
  netAmount: number;
  documentDate: string;
  projectId?: string;
}): Promise<Income> {
  const [category] = await ok<{ id: string }[]>(ewaToken, "GET", "/income-categories");
  return ok<Income>(ewaToken, "POST", "/incomes", {
    unitId: input.unitId,
    categoryId: category!.id,
    customerName: "Beta sp. z o.o.",
    documentNumber: "FS/10/2026",
    documentDate: input.documentDate,
    projectId: input.projectId ?? null,
    lines: [{ netAmount: input.netAmount, vatRate: "23" }],
  });
}

const getReport = (query = QUARTER, token = ewaToken) =>
  ok<LaborCostReport>(token, "GET", `/reports/labor-costs?${query}`);

const projectRow = (report: LaborCostReport, projectId: string): LaborCostProjectRow | undefined =>
  report.projects?.find((project) => project.projectId === projectId);

beforeAll(async () => {
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    products: [
      {
        key: "fynrafinance",
        clientId: "fynrafinance-web",
        clientSecret: "sekret-klienta-tylko-do-testow",
        scopes: [...CORE_MACHINE_SCOPES.split(" "), CORE_PERMISSIONS_REGISTER_SCOPE, CORE_USAGE_REPORT_SCOPE],
      },
    ],
  });
  setCoreRetryForTests({ attempts: 1, baseDelayMs: 1, maxDelayMs: 1 });
});

beforeEach(async () => {
  fakeCore.reset();
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  delete process.env.FYNRAFINANCE_CORE_JWKS;
  invalidatePermissionCache();
  invalidateDirectoryCache();
  resetMachineCoreTokenCache();
  resetStorageLimitForTests();
  vi.spyOn(globalThis, "fetch").mockImplementation(testFetch);
  const files = new Map<string, Uint8Array>();
  setFileStorageForTests({
    async putObject(key, body) {
      files.set(key, new Uint8Array(body));
    },
    async getObject(key) {
      const bytes = files.get(key)!;
      return { body: new Blob([new Uint8Array(bytes)]).stream(), contentLength: bytes.byteLength };
    },
    async deleteObject(key) {
      files.delete(key);
    },
    async listObjects(prefix) {
      return { keys: [...files.keys()].filter((key) => key.startsWith(prefix)).sort() };
    },
  });

  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("fynrafinance");
  krakowId = acme.addUnit({ name: "Oddział Kraków", type: "BRANCH" }).id;
  krakowSalesId = acme.addUnit({ name: "Sprzedaż Kraków", type: "TEAM", parentId: krakowId }).id;
  warehouseId = acme.addUnit({ name: "Magazyn", type: "BRANCH" }).id;
  const products = ["fynrafinance"];
  const person = (firstName: string, lastName: string, unitIds: string[] = []) =>
    acme.addEmployee({ firstName, lastName, unitIds, products });
  const role = (name: string, permissions: string[]) => acme.addRole({ name, product: "fynrafinance", permissions }).id;
  const give = (who: CreatedEmployeeWithAccount, roleId: string, unitId?: string) =>
    acme.assignRole({
      accountId: who.accountId,
      roleId,
      scope: unitId ? { type: "UNIT", unitId } : { type: "ORGANIZATION" },
    });
  const token = (who: CreatedEmployeeWithAccount) => acme.signUserToken(who.accountId, { audience: API });

  const jan = person("Jan", "Kowalski", [krakowId]);
  const anna = person("Anna", "Nowak", [krakowId]);
  const ewa = person("Ewa", "Zielińska");
  const marek = person("Marek", "Lis");
  const piotr = person("Piotr", "Wójcik");
  acme.addUnitMember({ unitId: krakowId, employeeId: anna.employeeId, role: "LEADER" });
  give(jan, role("Pracownik", [KEYS["expenses.submit"]]), krakowId);
  give(anna, role("Kierownik", [KEYS["expenses.read"], KEYS["expenses.approve"], KEYS["reports.read"]]), krakowId);
  const accountant = role("Księgowość", [
    KEYS["expenses.read"],
    KEYS["entries.manage"],
    KEYS["reports.read"],
    KEYS["labor_costs.read"],
    KEYS["settings.manage"],
  ]);
  give(ewa, accountant);
  // Marek widzi raporty całej firmy, ale bez kosztów pracy; Piotr ma rolę księgowości tylko w Krakowie
  give(marek, role("Zarząd", [KEYS["reports.read"]]));
  give(piotr, accountant, krakowId);
  [janToken, annaToken, ewaToken, marekToken, piotrToken] = (await Promise.all(
    [jan, anna, ewa, marek, piotr].map(token),
  )) as [string, string, string, string, string];

  warehouseProjectId = uuidv7();
  clientProjectId = uuidv7();
  await sendProject(acme.id, { projectId: warehouseProjectId, name: "Nowy magazyn" });
  await sendProject(acme.id, { projectId: clientProjectId, name: "Strona dla klienta" });
});

afterEach(() => {
  setFileStorageForTests(null);
  vi.restoreAllMocks();
});

afterAll(async () => {
  setCoreRetryForTests();
  await getDb().$disconnect();
});

describe("raport kosztów pracy (K-19, ADR-0128)", () => {
  it("liczy rentowność projektu jako przychody minus wydatki minus koszt pracy", async () => {
    await addIncome({
      unitId: warehouseId,
      netAmount: 30_000_00,
      documentDate: "2026-10-12",
      projectId: warehouseProjectId,
    });
    await addExpense({ netAmount: 11_400_00, documentDate: "2026-10-05", projectId: warehouseProjectId });
    await addExpense({ netAmount: 500_00, documentDate: "2026-10-06" });
    await addExpense({ netAmount: 900_00, documentDate: "2026-10-07", approve: false });
    await sendLaborMonth(
      acme.id,
      laborMonth({
        month: "2026-10",
        missingCount: 2,
        units: [{ unitId: warehouseId, amountMinor: 20_000_00 }],
        projects: [
          { kind: "PROJECT", projectId: warehouseProjectId, amountMinor: 7_900_00, minutes: 9_000 },
          { kind: "OTHER_PROJECTS", amountMinor: 1_100_00, includesSmaller: true },
        ],
      }),
    );

    const report = await getReport();

    expect(projectRow(report, warehouseProjectId)).toEqual({
      kind: "PROJECT",
      projectId: warehouseProjectId,
      projectName: "Nowy magazyn",
      incomeAmount: 30_000_00,
      costAmount: 11_400_00,
      skippedCostAmount: 0,
      laborCostAmount: 7_900_00,
      resultAmount: 10_700_00,
      missingRateCount: 0,
      laborMinutes: 9_000,
      laborCostMonths: 1,
      includesSmaller: false,
    });
    expect(report.projects!.map((row) => [row.kind, row.laborCostAmount])).toEqual([
      ["PROJECT", 7_900_00],
      ["OTHER_PROJECTS", 1_100_00],
      ["OUTSIDE_PROJECTS", 11_000_00],
    ]);
    // Wydatek bez projektu jest w sumie firmy, a niezaakceptowany nigdzie
    expect(report.totals).toEqual({
      incomeAmount: 30_000_00,
      costAmount: 11_900_00,
      skippedCostAmount: 0,
      laborCostAmount: 20_000_00,
      resultAmount: -1_900_00,
      missingRateCount: 0,
    });
    expect(report.months.map((month) => [month.month, month.laborCostAmount, month.received?.missingCount])).toEqual([
      ["2026-10", 20_000_00, 2],
      ["2026-11", null, undefined],
      ["2026-12", null, undefined],
    ]);
  });

  it("pomija wydatki z kategorii kosztów pracy tylko w miesiącach z sumami z HiraHR", async () => {
    const payroll = await ok<ExpenseCategory>(ewaToken, "POST", "/expense-categories", {
      name: "Lista płac",
      laborCost: true,
    });
    expect(payroll.laborCost).toBe(true);
    await addExpense({ netAmount: 8_000_00, documentDate: "2026-10-30", categoryId: payroll.id });
    await addExpense({ netAmount: 8_100_00, documentDate: "2026-11-30", categoryId: payroll.id });
    await sendLaborMonth(
      acme.id,
      laborMonth({ month: "2026-10", units: [{ unitId: krakowId, amountMinor: 21_000_00 }] }),
    );

    const report = await getReport();
    expect(report.totals).toMatchObject({
      costAmount: 8_100_00,
      skippedCostAmount: 8_000_00,
      laborCostAmount: 21_000_00,
      resultAmount: -29_100_00,
    });

    const plain = await ok<ExpenseCategory>(ewaToken, "PATCH", `/expense-categories/${payroll.id}`, {
      laborCost: false,
    });
    expect(plain.laborCost).toBe(false);
    expect((await getReport()).totals).toMatchObject({ costAmount: 16_100_00, skippedCostAmount: 0 });
  });

  it("sumuje jednostkę razem z zespołami i oznacza sumy z mniejszymi zespołami", async () => {
    await addIncome({ unitId: krakowSalesId, netAmount: 5_000_00, documentDate: "2026-11-03" });
    await sendLaborMonth(
      acme.id,
      laborMonth({
        month: "2026-11",
        units: [
          { unitId: krakowId, amountMinor: 15_000_00, includesSmaller: true },
          { unitId: krakowSalesId, amountMinor: 12_000_00 },
          { unitId: null, amountMinor: 9_000_00 },
        ],
        projects: [{ kind: "PROJECT", projectId: clientProjectId, amountMinor: 6_000_00 }],
      }),
    );

    // Token bez sesji nie ma nazw jednostek, więc porównujemy identyfikatory
    const report = await getReport();
    const units = Object.fromEntries(
      report.units.map((unit) => [
        unit.unitId ?? "firma",
        [unit.depth, unit.laborCostAmount, unit.resultAmount, unit.includesSmaller],
      ]),
    );
    expect(units).toEqual({
      [warehouseId]: [0, null, 0, false],
      [krakowId]: [0, 27_000_00, -22_000_00, true],
      [krakowSalesId]: [1, 12_000_00, -7_000_00, false],
      firma: [0, 9_000_00, -9_000_00, false],
    });
    expect(report.units.at(-1)!.unitId).toBeNull();

    // Wybrana jednostka: koszt pracy tylko jej i jej zespołów, bez projektów, bo ich koszt dotyczy całej firmy
    const krakow = await getReport(`${QUARTER}&unitId=${krakowId}`);
    expect(krakow.totals.laborCostAmount).toBe(27_000_00);
    expect(krakow.units.map((unit) => unit.unitId)).toEqual([krakowId, krakowSalesId]);
    expect(krakow.projects).toBeNull();
  });

  it("pokazuje same przychody i wydatki projektu, gdy firma nie ma sum z HiraHR", async () => {
    await addIncome({
      unitId: krakowId,
      netAmount: 4_000_00,
      documentDate: "2026-12-01",
      projectId: clientProjectId,
    });
    const report = await getReport();
    expect(report.projects).toHaveLength(1);
    expect(projectRow(report, clientProjectId)).toMatchObject({
      incomeAmount: 4_000_00,
      laborCostAmount: null,
      laborMinutes: null,
      laborCostMonths: 0,
      resultAmount: 4_000_00,
    });
    expect(report.months.every((month) => month.received === null)).toBe(true);
  });

  it("daje koszty pracy tylko osobie z uprawnieniem w całej firmie, a reszcie dopisek", async () => {
    await sendLaborMonth(
      acme.id,
      laborMonth({ month: "2026-10", units: [{ unitId: krakowId, amountMinor: 21_000_00 }] }),
    );
    for (const token of [janToken, annaToken, marekToken, piotrToken]) {
      const response = await api(token, "GET", `/reports/labor-costs?${QUARTER}`);
      expect(response.status).toBe(403);
      expect(response.data).toBeNull();
    }

    const summary = await ok<ReportSummary>(marekToken, "GET", `/reports/summary?${QUARTER}`);
    expect(summary.laborCostsExcluded).toBe(true);
    expect(summary.totals.costAmount).toBe(0);
    const earlier = "period=QUARTER&periodStart=2026-07-01";
    expect((await ok<ReportSummary>(marekToken, "GET", `/reports/summary?${earlier}`)).laborCostsExcluded).toBe(false);
  });
});

describe("drzewo jednostek w raporcie", () => {
  it("układa zespoły alfabetycznie pod najbliższą pokazaną jednostką, a jednostki bez nazwy na końcu", () => {
    const units = [
      { id: "a", parentId: null },
      { id: "b", parentId: "a" },
      { id: "c", parentId: "b" },
      { id: "d", parentId: "a" },
      { id: "e", parentId: null },
    ];
    const names = new Map([
      ["a", "Zarząd"],
      ["c", "Żagle"],
      ["d", "Łodzie"],
    ]);
    const rows = layoutUnitTree(units, new Set(["a", "c", "d", "e"]), names);
    expect(rows.map((row) => [row.unitId, row.depth, row.parentId])).toEqual([
      ["a", 0, null],
      ["d", 1, "a"],
      ["c", 1, "b"],
      ["e", 0, null],
    ]);
  });
});

describe("odbiór sum z HiraHR i projektów z KivoTasks", () => {
  it("przyjmuje miesiąc dopiero z kompletem części, w dowolnej kolejności", async () => {
    const month = laborMonth({
      month: "2026-10",
      units: [{ unitId: krakowId, amountMinor: 200_000_00 }],
      projects: Array.from({ length: 120 }, () => ({
        kind: "PROJECT" as const,
        projectId: uuidv7(),
        amountMinor: 1_000_00,
      })),
    });
    const events = laborEvents(acme.id, month).reverse();
    expect(events.length).toBeGreaterThan(1);
    for (const event of events.slice(0, -1)) await deliver(event);
    expect(await storedMonths(acme.id)).toEqual([]);
    expect((await getReport()).totals.laborCostAmount).toBeNull();

    await deliver(events.at(-1)!);
    const [stored] = await storedMonths(acme.id);
    expect(stored).toMatchObject({ month: "2026-10", revision: 1, employeeCount: 9 });
    expect(stored!.projects).toHaveLength(121);
    const parts = await withOrganizationSystem(getDb(), acme.id, (tx) => tx.laborCostPart.count());
    expect(parts).toBe(0);
  });

  it("nowsza wersja zastępuje poprzednią, a spóźniona starsza nic nie zmienia", async () => {
    const units = (amountMinor: number) => [{ unitId: krakowId, amountMinor }];
    await sendLaborMonth(acme.id, laborMonth({ month: "2026-10", revision: 2, units: units(22_000_00) }));
    await sendLaborMonth(acme.id, laborMonth({ month: "2026-10", revision: 1, units: units(21_000_00) }));
    expect((await getReport()).totals.laborCostAmount).toBe(22_000_00);
    await sendLaborMonth(acme.id, laborMonth({ month: "2026-10", revision: 3, units: units(23_000_00) }));
    expect((await getReport()).totals.laborCostAmount).toBe(23_000_00);
    expect(await storedMonths(acme.id)).toHaveLength(1);
  });

  it("pomija zdarzenie z niezgodnym zasobem albo z innej aplikacji", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const [event] = laborEvents(
      acme.id,
      laborMonth({ month: "2026-10", units: [{ unitId: krakowId, amountMinor: 21_000_00 }] }),
    );
    await expect(deliver({ ...event!, id: uuidv7(), source: "timotime" })).resolves.toBe("processed");
    await expect(deliver({ ...event!, id: uuidv7(), resourceId: "2026-09:1" })).resolves.toBe("processed");
    await expect(deliver({ ...event!, id: uuidv7(), resourceVersion: 7 })).resolves.toBe("processed");
    expect(await storedMonths(acme.id)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(3);
    // Kwoty nie trafiają do logów
    expect(JSON.stringify(warn.mock.calls)).not.toContain("2100000");
  });

  it("nie miesza danych dwóch firm", async () => {
    const beta = fakeCore.organization({ name: "Beta", domain: "beta.test" });
    beta.grantEntitlement("fynrafinance");
    await sendProject(beta.id, { projectId: uuidv7(), name: "Projekt Bety" });
    await sendLaborMonth(beta.id, laborMonth({ month: "2026-10", units: [{ unitId: null, amountMinor: 50_000_00 }] }));

    const report = await getReport();
    expect(report.totals.laborCostAmount).toBeNull();
    expect(report.months[0]!.received).toBeNull();
    const projects = await ok<ProjectRef[]>(ewaToken, "GET", "/projects");
    expect(projects.map((project) => project.name)).toEqual(["Nowy magazyn", "Strona dla klienta"]);
    expect(await storedMonths(beta.id)).toHaveLength(1);
  });

  it("zmienia nazwę projektu, a starszej nazwy nie przywraca", async () => {
    await sendProject(acme.id, { projectId: clientProjectId, name: "Sklep dla klienta" }, 3);
    await sendProject(acme.id, { projectId: clientProjectId, name: "Stara nazwa" }, 2);
    const projects = await ok<ProjectRef[]>(ewaToken, "GET", "/projects");
    expect(projects.map((project) => project.name)).toEqual(["Nowy magazyn", "Sklep dla klienta"]);
  });
});

describe("projekt przy wydatku i przychodzie", () => {
  it("wybiera go osoba z `entries.manage` po złożeniu wydatku; autor i kierownik go nie widzą", async () => {
    const categories = await ok<ExpenseCategory[]>(janToken, "GET", "/expense-categories");
    const draft = await ok<Expense>(janToken, "POST", "/expenses", {
      unitId: krakowId,
      categoryId: categories[0]!.id,
      merchantName: "Hurtownia Folia",
      documentDate: "2026-10-05",
      lines: [{ netAmount: 100_00, vatRate: "23" }],
    });
    expect(draft).toMatchObject({ project: null, canSetProject: false });

    const id = await addExpense({ netAmount: 200_00, documentDate: "2026-10-05", approve: false });
    expect((await ok<Expense>(ewaToken, "GET", `/expenses/${id}`)).canSetProject).toBe(true);
    const saved = await ok<Expense>(ewaToken, "PUT", `/expenses/${id}/project`, { projectId: clientProjectId });
    expect(saved.project).toEqual({ id: clientProjectId, name: "Strona dla klienta" });

    for (const token of [janToken, annaToken]) {
      const seen = await ok<Expense>(token, "GET", `/expenses/${id}`);
      expect(seen).toMatchObject({ project: null, canSetProject: false });
      expect(JSON.stringify(seen)).not.toContain("Strona dla klienta");
      const denied = await api(token, "PUT", `/expenses/${id}/project`, { projectId: null });
      expect(denied.status).toBe(403);
      expect((await api(token, "GET", "/projects")).status).toBe(403);
    }

    const cleared = await ok<Expense>(ewaToken, "PUT", `/expenses/${id}/project`, { projectId: null });
    expect(cleared.project).toBeNull();
  });

  it("nie przyjmuje nieznanego ani zarchiwizowanego projektu, a wcześniej wybrany zostaje", async () => {
    const id = await addExpense({ netAmount: 200_00, documentDate: "2026-10-05", projectId: clientProjectId });
    await sendProject(acme.id, { projectId: clientProjectId, name: "Strona dla klienta", archived: true }, 2);

    expect((await ok<Expense>(ewaToken, "GET", `/expenses/${id}`)).project?.id).toBe(clientProjectId);
    expect((await ok<ProjectRef[]>(ewaToken, "GET", "/projects")).map((project) => project.id)).toEqual([
      warehouseProjectId,
    ]);

    const other = await addExpense({ netAmount: 300_00, documentDate: "2026-10-06" });
    for (const projectId of [clientProjectId, uuidv7()]) {
      const response = await api(ewaToken, "PUT", `/expenses/${other}/project`, { projectId });
      expect(response.status).toBe(422);
      expect(response.error?.code).toBe("VALIDATION_FAILED");
    }
  });

  it("zapisuje, zmienia i usuwa projekt przychodu", async () => {
    const income = await addIncome({
      unitId: krakowId,
      netAmount: 1_000_00,
      documentDate: "2026-10-12",
      projectId: clientProjectId,
    });
    expect(income.project).toEqual({ id: clientProjectId, name: "Strona dla klienta" });
    const changed = await ok<Income>(ewaToken, "PATCH", `/incomes/${income.id}`, { projectId: warehouseProjectId });
    expect(changed.project?.name).toBe("Nowy magazyn");
    // Zmiana innego pola zostawia projekt
    const renamed = await ok<Income>(ewaToken, "PATCH", `/incomes/${income.id}`, { customerName: "Gamma" });
    expect(renamed.project?.name).toBe("Nowy magazyn");
    // Anna widzi przychód przez `reports.read`, ale bez projektu
    expect((await ok<Income>(annaToken, "GET", `/incomes/${income.id}`)).project).toBeNull();
    const cleared = await ok<Income>(ewaToken, "PATCH", `/incomes/${income.id}`, { projectId: null });
    expect(cleared.project).toBeNull();
    const unknown = await api(ewaToken, "PATCH", `/incomes/${income.id}`, { projectId: uuidv7() });
    expect(unknown.status).toBe(422);
  });
});
