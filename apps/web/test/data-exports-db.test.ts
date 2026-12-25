/**
 * K-26 (ADR-0120): część FynraFinance w eksporcie danych firmy. Prawdziwy PostgreSQL z RLS i atrapa Core.
 */
import { uuidv7 } from "@monorise-team/events";
import { CoreApiError } from "@monorise-team/sdk";
import type { ExportFile, ExportWriter } from "@monorise-team/sdk/exports";
import { createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import {
  ensureDefaultExpenseCategories,
  ensureDefaultIncomeCategories,
  Prisma,
  withCompanyExport,
  withOrganizationSystem,
  withUser,
} from "@fynrafinance/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailure } from "@/server/api";
import { getMachineCoreClient, resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { invalidateDirectoryCache } from "@/server/core-directory";
import { CORE_DATA_REQUESTS_WRITE_SCOPE, CORE_MACHINE_SCOPES, CORE_USAGE_REPORT_SCOPE } from "@/server/core-machine";
import {
  collectCompanyData,
  createFynraFinanceDataExports,
  EXPORTED_MODELS,
  NOT_EXPORTED_MODELS,
  type CollectOptions,
} from "@/server/data-exports";
import { getDb } from "@/server/db";
import { createCoreEventConsumer } from "@/server/event-feed";
import { setFileStorageForTests } from "@/server/file-storage";

const FAKE_CORE_URL = "http://core.data-exports.test";
const CLIENT = { clientId: "fynrafinance-web", clientSecret: "sekret-klienta-tylko-do-testow" };
const SESSION_SECRET = "sekret-sesji-nie-moze-trafic-do-eksportu";
const PDF_BYTES = new TextEncoder().encode("%PDF-1.4\n%test\n");
const at = (value: string) => new Date(`${value}Z`);

interface Person {
  organizationId: string;
  accountId: string;
  employeeId: string;
}

type Row = Record<string, unknown>;

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let beta: FakeOrganizationBuilder;
let acmeUnitId: string;
let betaUnitId: string;
let anna: Person;
let jan: Person;
let ola: Person;
const memoryObjects = new Map<string, Uint8Array>();

const addPerson = (organization: FakeOrganizationBuilder, firstName: string, lastName: string): Person => {
  const { accountId, employeeId } = organization.addEmployee({ firstName, lastName, products: ["fynrafinance"] });
  return { organizationId: organization.id, accountId, employeeId };
};

function setupMemoryStorage(failKey?: string, failError?: Error) {
  setFileStorageForTests({
    putObject: async (key, body) => {
      memoryObjects.set(key, new Uint8Array(body));
    },
    getObject: async (key) => {
      if (failKey && key === failKey) {
        throw failError ?? new ApiFailure(404, "NOT_FOUND", "Nie znaleziono dokumentu");
      }
      const stored = memoryObjects.get(key);
      if (!stored) {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono dokumentu");
      }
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
    deleteObject: async (key) => {
      memoryObjects.delete(key);
    },
    listObjects: async (prefix) => ({
      keys: [...memoryObjects.keys()].filter((key) => key.startsWith(prefix)).sort(),
    }),
  });
}

async function seedExpenseWithDoc(
  person: Person,
  unitId: string,
  options: {
    documentNumber: string;
    merchantName: string;
    documentDate: string;
    netAmount: bigint;
    vatAmount: bigint;
    status?: "DRAFT" | "SUBMITTED" | "APPROVED" | "SETTLED";
    fileName?: string;
    decider?: Person;
    currency?: string;
    exchangeRate?: string;
    netAmountPln?: bigint;
    vatAmountPln?: bigint;
  },
) {
  const db = getDb();
  const expenseId = uuidv7();
  const docId = uuidv7();
  const storageKey = `expenses/${person.organizationId}/${expenseId}/${docId}`;
  const status = options.status ?? "SETTLED";
  const currency = options.currency ?? "PLN";
  const grossAmount = options.netAmount + options.vatAmount;
  const netPln = options.netAmountPln ?? options.netAmount;
  const vatPln = options.vatAmountPln ?? options.vatAmount;
  const grossPln = netPln + vatPln;
  memoryObjects.set(storageKey, PDF_BYTES);

  await withUser(db, person, async (tx) => {
    await ensureDefaultExpenseCategories(tx, person.organizationId);
    const category = await tx.expenseCategory.findFirstOrThrow({ orderBy: { position: "asc" } });
    await tx.expense.create({
      data: {
        id: expenseId,
        organizationId: person.organizationId,
        accountId: person.accountId,
        employeeId: person.employeeId,
        unitId,
        categoryId: category.id,
        merchantName: options.merchantName,
        documentNumber: options.documentNumber,
        documentDate: new Date(`${options.documentDate}T00:00:00.000Z`),
        description: `Opis ${options.documentNumber}`,
        currency,
        ...(options.exchangeRate
          ? {
              exchangeRate: options.exchangeRate,
              exchangeRateDate: new Date(`${options.documentDate}T00:00:00.000Z`),
              exchangeRateTable: "230/A/NBP/2026",
              exchangeRateSource: "NBP" as const,
            }
          : {}),
        status,
        ...(status !== "DRAFT" ? { submittedAt: at("2026-11-28T08:00:00") } : {}),
        ...(status === "APPROVED" || status === "SETTLED"
          ? {
              decidedByAccountId: options.decider?.accountId ?? anna.accountId,
              decidedAt: at("2026-11-29T09:00:00"),
            }
          : {}),
        ...(status === "SETTLED"
          ? {
              settledByAccountId: options.decider?.accountId ?? anna.accountId,
              settledAt: at("2026-11-30T10:00:00"),
            }
          : {}),
        lines: {
          create: {
            id: uuidv7(),
            position: 1,
            description: `Pozycja ${options.documentNumber}`,
            netAmount: options.netAmount,
            vatRate: options.vatAmount === 0n ? "RATE_0" : "RATE_23",
            vatAmount: options.vatAmount,
            grossAmount,
            netAmountPln: netPln,
            vatAmountPln: vatPln,
            grossAmountPln: grossPln,
          },
        },
        events: {
          create: {
            id: uuidv7(),
            actorAccountId: person.accountId,
            type: status === "DRAFT" ? "CREATED" : "SETTLED",
          },
        },
      },
    });
    await tx.expenseDocument.create({
      data: {
        id: docId,
        organizationId: person.organizationId,
        expenseId,
        fileName: options.fileName ?? `${options.documentNumber}.pdf`,
        contentType: "application/pdf",
        sizeBytes: PDF_BYTES.byteLength,
        sha256: "a".repeat(64),
        storageKey,
        uploadedByAccountId: person.accountId,
      },
    });
  });

  return { expenseId, docId, storageKey };
}

/** Zbiera tabele i pliki do pamięci w kształcie eksportu. */
async function collect(organizationId: string, options: Partial<CollectOptions> = {}) {
  const tables = new Map<string, Row[]>();
  const files: ExportFile[] = [];
  const writer: ExportWriter = {
    addTable: async ({ name, columns, rows }) => {
      const list: Row[] = [];
      for await (const row of rows) {
        list.push(Object.fromEntries(columns.map(({ key, value }) => [key, value(row)])));
      }
      tables.set(name, list);
    },
    addFile: async (file) => {
      files.push(file);
    },
    describeFolder: () => {},
  };
  const job = { organizationId, organizationName: "Acme", exportId: uuidv7(), attempt: 1 };
  await collectCompanyData(writer, job, new AbortController().signal, {
    db: getDb(),
    core: getMachineCoreClient(),
    ...options,
  });
  return { tables, files };
}

describe("eksport danych firmy", () => {
  beforeAll(async () => {
    setCoreRetryForTests(false);
    fakeCore = await createFakeCore({
      issuer: FAKE_CORE_URL,
      coreApiUrl: FAKE_CORE_URL,
      products: [
        {
          key: "fynrafinance",
          ...CLIENT,
          scopes: [...CORE_MACHINE_SCOPES.split(" "), CORE_USAGE_REPORT_SCOPE, CORE_DATA_REQUESTS_WRITE_SCOPE],
        },
      ],
    });
  });

  beforeEach(() => {
    fakeCore.reset();
    memoryObjects.clear();
    setupMemoryStorage();
    vi.stubEnv("CORE_AUTH_URL", FAKE_CORE_URL);
    vi.stubEnv("CORE_API_URL", FAKE_CORE_URL);
    vi.stubGlobal("fetch", fakeCore.fetch);
    resetMachineCoreTokenCache();
    acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
    acme.grantEntitlement("fynrafinance");
    acmeUnitId = acme.addUnit({ name: "Centrala", type: "BRANCH" }).id;
    beta = fakeCore.organization({ name: "Beta", domain: "beta.test" });
    beta.grantEntitlement("fynrafinance");
    betaUnitId = beta.addUnit({ name: "Beta HQ", type: "BRANCH" }).id;
    anna = addPerson(acme, "Anna", "Nowak");
    jan = addPerson(acme, "Jan", "Kowalski");
    ola = addPerson(beta, "Ola", "Obca");
  });

  afterEach(async () => {
    const db = getDb();
    await db.session.deleteMany({ where: { organizationId: { in: [acme.id, beta.id] } } });
    await db.personRemovalFile.deleteMany({ where: { organizationId: { in: [acme.id, beta.id] } } });
    // Aplikacja nie może usuwać zleceń, a niepotwierdzone podjęłaby pętla w kolejnym teście
    await db.personRemoval.updateMany({ where: { organizationId: acme.id }, data: { confirmedAt: new Date() } });
    setFileStorageForTests(null);
    invalidateDirectoryCache();
    resetMachineCoreTokenCache();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    setCoreRetryForTests();
    await getDb().$disconnect();
  });

  it("odbiera zlecenie z Core, wysyła archiwum i potwierdza swoją część", async () => {
    await seedExpenseWithDoc(anna, acmeUnitId, {
      documentNumber: "FV-1-2026",
      merchantName: "Hotel Gdańsk",
      documentDate: "2026-11-26",
      netAmount: 100_000n,
      vatAmount: 23_000n,
      decider: jan,
    });
    const { id } = fakeCore.requestDataExport(acme.id);
    await createFynraFinanceDataExports().runOnce();
    expect(fakeCore.dataExports(acme.id)).toMatchObject([
      {
        id,
        parts: [
          { product: null, completedAt: null },
          { product: "fynrafinance", completedAt: expect.any(String), files: [{ name: "fynrafinance-1.zip" }] },
        ],
      },
    ]);
  });

  it("oddaje wszystkie tabele i dokumenty (także usuniętej osoby), bez danych innej firmy i sekretów", async () => {
    const db = getDb();
    const annaExp = await seedExpenseWithDoc(anna, acmeUnitId, {
      documentNumber: "FV/10/2026",
      merchantName: "Orlen",
      documentDate: "2026-11-26",
      netAmount: 1000n,
      vatAmount: 234n,
      decider: jan,
      fileName: "paragon.pdf",
    });
    const janExp = await seedExpenseWithDoc(jan, acmeUnitId, {
      documentNumber: "BIL/2026",
      merchantName: "Koleje",
      documentDate: "2026-11-27",
      netAmount: 1999n,
      vatAmount: 0n,
      currency: "EUR",
      exchangeRate: "4.2954",
      netAmountPln: 8587n,
      vatAmountPln: 0n,
      decider: anna,
      fileName: "bilet.pdf",
    });
    await seedExpenseWithDoc(ola, betaUnitId, {
      documentNumber: "BETA/1/2026",
      merchantName: "Tajne Beta",
      documentDate: "2026-11-27",
      netAmount: 5000n,
      vatAmount: 0n,
      decider: addPerson(beta, "Piotr", "Obcy"),
    });

    const incomeId = uuidv7();
    const incomeDocId = uuidv7();
    const incomeDocKey = `incomes/${acme.id}/${incomeId}/${incomeDocId}`;
    memoryObjects.set(incomeDocKey, PDF_BYTES);
    let budgetId = "";
    await withUser(db, anna, async (tx) => {
      await ensureDefaultExpenseCategories(tx, acme.id);
      await ensureDefaultIncomeCategories(tx, acme.id);
      const expenseCategory = await tx.expenseCategory.findFirstOrThrow({ orderBy: { position: "asc" } });
      const incomeCategory = await tx.incomeCategory.findFirstOrThrow({ orderBy: { position: "asc" } });
      await tx.income.create({
        data: {
          id: incomeId,
          organizationId: acme.id,
          unitId: acmeUnitId,
          categoryId: incomeCategory.id,
          customerName: "Klient Sp. z o.o.",
          documentNumber: "FS/1/2026",
          documentDate: new Date("2026-11-20T00:00:00.000Z"),
          currency: "PLN",
          createdByAccountId: anna.accountId,
          updatedByAccountId: anna.accountId,
          lines: {
            create: {
              id: uuidv7(),
              position: 1,
              netAmount: 200_000n,
              vatRate: "RATE_23",
              vatAmount: 46_000n,
              grossAmount: 246_000n,
              netAmountPln: 200_000n,
              vatAmountPln: 46_000n,
              grossAmountPln: 246_000n,
            },
          },
        },
      });
      await tx.incomeDocument.create({
        data: {
          id: incomeDocId,
          organizationId: acme.id,
          incomeId,
          fileName: "sprzedaz.pdf",
          contentType: "application/pdf",
          sizeBytes: PDF_BYTES.byteLength,
          sha256: "b".repeat(64),
          storageKey: incomeDocKey,
          uploadedByAccountId: anna.accountId,
        },
      });
      budgetId = uuidv7();
      await tx.budget.create({
        data: {
          id: budgetId,
          organizationId: acme.id,
          unitId: acmeUnitId,
          categoryId: expenseCategory.id,
          period: "QUARTER",
          periodStart: new Date("2026-10-01T00:00:00.000Z"),
          amount: 100_000n,
          createdByAccountId: anna.accountId,
          updatedByAccountId: anna.accountId,
        },
      });
      const alertId = uuidv7();
      await tx.budgetAlert.create({
        data: {
          id: alertId,
          organizationId: acme.id,
          budgetId,
          threshold: 80,
          spentAmount: 85_000n,
          budgetAmount: 100_000n,
        },
      });
      await tx.inboxItem.create({
        data: {
          id: uuidv7(),
          organizationId: acme.id,
          recipientAccountId: anna.accountId,
          kind: "BUDGET_THRESHOLD",
          budgetAlertId: alertId,
        },
      });
    });

    const projectId = uuidv7();
    await withOrganizationSystem(db, acme.id, async (tx) => {
      await tx.kivotasksProject.create({
        data: {
          organizationId: acme.id,
          projectId,
          name: "Nowy magazyn",
          status: "STARTED",
          archived: false,
          resourceVersion: 1,
        },
      });
      await tx.laborCostMonth.create({
        data: {
          organizationId: acme.id,
          month: "2026-11",
          revision: 1,
          currency: "PLN",
          amount: 2_310_000n,
          employeeCount: 3,
          missingCount: 0,
          units: [{ unitId: acmeUnitId, amountMinor: 2_310_000, employeeCount: 3, includesSmaller: false }],
          projects: [
            {
              kind: "PROJECT",
              projectId,
              amountMinor: 790_000,
              minutes: 7_680,
              employeeCount: 3,
              includesSmaller: false,
            },
            {
              kind: "OUTSIDE_PROJECTS",
              projectId: null,
              amountMinor: 1_520_000,
              minutes: 20_640,
              employeeCount: 3,
              includesSmaller: true,
            },
          ],
        },
      });
    });
    await withUser(db, anna, (tx) => tx.income.update({ where: { id: incomeId }, data: { projectId } }));

    await db.session.create({
      data: {
        id: uuidv7(),
        accountId: anna.accountId,
        organizationId: acme.id,
        expiresAt: at("2027-01-01T00:00:00"),
        data: SESSION_SECRET,
      },
    });

    // Anonimizacja Jana w Core i w FynraFinance: zatrzymany wydatek i jego plik zostają pod zamaskowanym nazwiskiem.
    fakeCore.anonymizeEmployee(acme.id, jan.employeeId);
    const consumer = createCoreEventConsumer(db);
    const page = await getMachineCoreClient().listProductEvents({
      path: { productKey: "fynrafinance" },
      query: { limit: 50 },
    });
    const anonEvent = page.items.find(
      (item) => item.type === "organization.employee.anonymized" && item.resourceId === jan.employeeId,
    );
    expect(anonEvent).toBeDefined();
    await consumer.handle(anonEvent!);

    const { tables, files } = await collect(acme.id);

    expect([...tables.keys()]).toEqual([
      "kategorie-wydatkow",
      "wydatki",
      "pozycje-wydatkow",
      "historia-wydatkow",
      "dokumenty-wydatkow",
      "kategorie-przychodow",
      "przychody",
      "pozycje-przychodow",
      "dokumenty-przychodow",
      "budzety",
      "ostrzezenia-budzetow",
      "projekty-kivotasks",
      "koszty-pracy",
      "koszty-pracy-jednostek",
      "koszty-pracy-projektow",
      "ustawienia-firmy",
    ]);
    expect(tables.get("wydatki")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ documentNumber: "FV/10/2026", person: "Anna Nowak", grossAmount: 12.34 }),
        expect.objectContaining({
          documentNumber: "BIL/2026",
          person: "Usunięta osoba #1",
          personEmployeeId: jan.employeeId,
          grossAmount: 19.99,
          exchangeRate: 4.2954,
          exchangeRateSource: "Kurs NBP",
        }),
      ]),
    );
    expect(tables.get("przychody")).toMatchObject([
      { documentNumber: "FS/1/2026", project: "Nowy magazyn", projectId },
    ]);
    expect(tables.get("projekty-kivotasks")).toMatchObject([{ projectId, name: "Nowy magazyn", archived: false }]);
    expect(tables.get("koszty-pracy")).toMatchObject([
      { month: "2026-11", amount: 23_100, currency: "PLN", employeeCount: 3, missingCount: 0 },
    ]);
    expect(tables.get("koszty-pracy-jednostek")).toMatchObject([
      { month: "2026-11", unitId: acmeUnitId, amount: 23_100, employeeCount: 3, includesSmaller: false },
    ]);
    expect(tables.get("koszty-pracy-projektow")).toMatchObject([
      { month: "2026-11", kind: "Projekt", projectId, amount: 7_900, minutes: 7_680, includesSmaller: false },
      { month: "2026-11", kind: "Poza projektami", projectId: null, amount: 15_200, includesSmaller: true },
    ]);
    expect(files.map((file) => file.path).sort()).toEqual([
      "dokumenty/przychody/FS-1-2026/sprzedaz.pdf",
      "dokumenty/wydatki/BIL-2026/bilet.pdf",
      "dokumenty/wydatki/FV-10-2026/paragon.pdf",
    ]);

    const serialized = JSON.stringify([...tables.values()]);
    expect(serialized).not.toContain("Tajne Beta");
    expect(serialized).not.toContain(SESSION_SECRET);
    expect(serialized).not.toContain(annaExp.storageKey);
    expect(serialized).not.toContain(janExp.storageKey);
    expect(serialized).not.toContain(incomeDocKey);
  });

  it("czyta duże tabele stronami bez zgubionych i powtórzonych wierszy", async () => {
    const numbers = ["W-01", "W-02", "W-03", "W-04", "W-05"];
    for (const documentNumber of numbers) {
      await seedExpenseWithDoc(anna, acmeUnitId, {
        documentNumber,
        merchantName: "Dostawca",
        documentDate: "2026-11-15",
        netAmount: 1000n,
        vatAmount: 230n,
        decider: jan,
      });
    }
    for (const pageSize of [2, 5]) {
      const rows = (await collect(acme.id, { pageSize })).tables.get("wydatki")!;
      expect(rows.map((row) => row.documentNumber).sort()).toEqual(numbers);
    }
  });

  it("brak obiektu oznacza fileIncluded=false, a inny błąd magazynu przerywa eksport", async () => {
    const seeded = await seedExpenseWithDoc(anna, acmeUnitId, {
      documentNumber: "FV-MISS",
      merchantName: "Dostawca",
      documentDate: "2026-11-15",
      netAmount: 1000n,
      vatAmount: 230n,
      decider: jan,
    });
    memoryObjects.delete(seeded.storageKey);
    const result = await collect(acme.id);
    expect(result.tables.get("dokumenty-wydatkow")).toMatchObject([{ archivePath: null, fileIncluded: false }]);
    expect(result.files).toEqual([]);

    setupMemoryStorage(seeded.storageKey, new ApiFailure(503, "INTERNAL_ERROR", "Magazyn niedostępny"));
    await expect(collect(acme.id)).rejects.toThrow("Magazyn niedostępny");
  });

  it("po końcu dostępu oddaje dane bez nazwisk, a przy awarii Core przerywa próbę", async () => {
    await seedExpenseWithDoc(jan, acmeUnitId, {
      documentNumber: "FV-CORE",
      merchantName: "Dostawca",
      documentDate: "2026-11-27",
      netAmount: 1000n,
      vatAmount: 230n,
      decider: anna,
    });
    const failing = (status: number) => ({
      listProductDirectoryEmployees: () =>
        Promise.reject(new CoreApiError({ status, code: "X", message: "Odmowa", details: [], requestId: "r" })),
    });
    const rows = (await collect(acme.id, { core: failing(403) })).tables.get("wydatki")!;
    expect(rows).toMatchObject([{ person: undefined, personEmployeeId: jan.employeeId }]);
    await expect(collect(acme.id, { core: failing(503) })).rejects.toThrow("Odmowa");
  });

  it("nie pozwala nic zapisać w transakcji eksportu", async () => {
    await expect(
      withCompanyExport(getDb(), acme.id, (tx) =>
        tx.expenseCategory.deleteMany({ where: { organizationId: acme.id } }),
      ),
    ).rejects.toThrow(/read-only transaction/);
  });

  it("zna każdą tabelę w bazie", () => {
    expect([...EXPORTED_MODELS, ...Object.keys(NOT_EXPORTED_MODELS)].sort()).toEqual(
      Object.keys(Prisma.ModelName).sort(),
    );
  });
});
