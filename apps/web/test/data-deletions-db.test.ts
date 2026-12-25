/**
 * K-26 (ADR-0120): usunięcie danych firmy z FynraFinance po końcu umowy. Prawdziwy PostgreSQL z RLS i atrapa Core.
 */
import { uuidv7 } from "@monorise-team/events";
import { createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import {
  ensureDefaultExpenseCategories,
  ensureDefaultIncomeCategories,
  isCompanyRemoved,
  markCompanyRemoved,
  Prisma,
  withCompanyRemoval,
  withOrganizationSystem,
  withUser,
  type Tx,
} from "@fynrafinance/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailure } from "@/server/api";
import { getMachineCoreClient, resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { invalidateDirectoryCache } from "@/server/core-directory";
import { CORE_DATA_REQUESTS_WRITE_SCOPE, CORE_MACHINE_SCOPES, CORE_USAGE_REPORT_SCOPE } from "@/server/core-machine";
import {
  createFynraFinanceDataDeletions,
  DELETED_MODELS,
  deleteCompanyData,
  KEPT_MODELS,
} from "@/server/data-deletions";
import { getDb } from "@/server/db";
import {
  buildExpenseDocumentStorageKey,
  buildIncomeDocumentStorageKey,
  expenseDocumentsPrefix,
  incomeDocumentsPrefix,
} from "@/server/document-helpers";
import { createCoreEventConsumer } from "@/server/event-feed";
import { setFileStorageForTests } from "@/server/file-storage";

const FAKE_CORE_URL = "http://core.data-deletions.test";
const CLIENT = { clientId: "fynrafinance-web", clientSecret: "sekret-klienta-tylko-do-testow" };
const PDF_BYTES = new TextEncoder().encode("%PDF-1.4\n%test\n");
const at = (value: string) => new Date(`${value}Z`);

interface Person {
  organizationId: string;
  accountId: string;
  employeeId: string;
}

interface SeededIds {
  expenseId: string;
  expenseCategoryId: string;
  incomeId: string;
  budgetId: string;
  alertId: string;
  expenseDocKey: string;
  incomeDocKey: string;
  orphanKey: string;
}

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let beta: FakeOrganizationBuilder;
let acmeUnitId: string;
let betaUnitId: string;
let anna: Person;
let jan: Person;
let ola: Person;
let piotr: Person;
let acmeSeed: SeededIds;
let betaSeed: SeededIds;
const memoryObjects = new Map<string, Uint8Array>();

const addPerson = (organization: FakeOrganizationBuilder, firstName: string, lastName: string): Person => {
  const { accountId, employeeId } = organization.addEmployee({ firstName, lastName, products: ["fynrafinance"] });
  return { organizationId: organization.id, accountId, employeeId };
};

function setupMemoryStorage(): void {
  setFileStorageForTests({
    putObject: async (key, body) => {
      memoryObjects.set(key, new Uint8Array(body));
    },
    getObject: async (key) => {
      const stored = memoryObjects.get(key);
      if (!stored) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono dokumentu");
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

/** Po jednym wierszu w każdej tabeli z danymi firmy oraz dokumenty i osierocony plik w magazynie. */
async function addRecords(person: Person, decider: Person, unitId: string): Promise<SeededIds> {
  const db = getDb();
  const { organizationId, accountId, employeeId } = person;
  const expenseId = uuidv7();
  const expenseDocId = uuidv7();
  const expenseDocKey = buildExpenseDocumentStorageKey({ organizationId, expenseId, documentId: expenseDocId });
  const incomeId = uuidv7();
  const incomeDocId = uuidv7();
  const incomeDocKey = buildIncomeDocumentStorageKey({ organizationId, incomeId, documentId: incomeDocId });
  const orphanKey = `${expenseDocumentsPrefix(organizationId)}orphan/leftover`;
  const budgetId = uuidv7();
  const alertId = uuidv7();
  let expenseCategoryId = "";

  memoryObjects.set(expenseDocKey, PDF_BYTES);
  memoryObjects.set(incomeDocKey, PDF_BYTES);
  memoryObjects.set(orphanKey, PDF_BYTES);

  // Projekt jest przy wydatku i przychodzie, więc usuwanie musi zachować kolejność
  const projectId = uuidv7();
  await withOrganizationSystem(db, organizationId, async (tx) => {
    await tx.kivotasksProject.create({
      data: { organizationId, projectId, name: "Nowy magazyn", status: "STARTED", archived: false, resourceVersion: 1 },
    });
    const month = { organizationId, month: "2026-11", revision: 1 };
    await tx.laborCostPart.create({ data: { ...month, revision: 2, part: 1, data: {} } });
    await tx.laborCostMonth.create({
      data: { ...month, currency: "PLN", amount: 1n, employeeCount: 3, missingCount: 0, units: [], projects: [] },
    });
  });

  await withUser(db, person, async (tx) => {
    await ensureDefaultExpenseCategories(tx, organizationId);
    await ensureDefaultIncomeCategories(tx, organizationId);
    const expenseCategory = await tx.expenseCategory.findFirstOrThrow({ orderBy: { position: "asc" } });
    const incomeCategory = await tx.incomeCategory.findFirstOrThrow({ orderBy: { position: "asc" } });
    expenseCategoryId = expenseCategory.id;

    // Rozliczony wydatek, którego zwykle nie da się usunąć (dokument księgowy zatrzymany po usunięciu osoby)
    await tx.expense.create({
      data: {
        id: expenseId,
        organizationId,
        accountId,
        employeeId,
        unitId,
        categoryId: expenseCategory.id,
        projectId,
        merchantName: "Hotel Gdańsk",
        documentNumber: "FV/10/2026",
        documentDate: new Date("2026-11-27T00:00:00.000Z"),
        description: "Nocleg",
        currency: "PLN",
        status: "SETTLED",
        submittedAt: at("2026-11-28T08:00:00"),
        decidedByAccountId: decider.accountId,
        decidedAt: at("2026-11-29T09:00:00"),
        settledByAccountId: decider.accountId,
        settledAt: at("2026-11-30T10:00:00"),
        lines: {
          create: {
            id: uuidv7(),
            position: 1,
            description: "Nocleg",
            netAmount: 1000n,
            vatRate: "RATE_23",
            vatAmount: 230n,
            grossAmount: 1230n,
            netAmountPln: 1000n,
            vatAmountPln: 230n,
            grossAmountPln: 1230n,
          },
        },
        events: {
          create: {
            id: uuidv7(),
            actorAccountId: accountId,
            type: "CREATED",
          },
        },
      },
    });
    await tx.expenseDocument.create({
      data: {
        id: expenseDocId,
        organizationId,
        expenseId,
        fileName: "faktura.pdf",
        contentType: "application/pdf",
        sizeBytes: PDF_BYTES.byteLength,
        sha256: "a".repeat(64),
        storageKey: expenseDocKey,
        uploadedByAccountId: accountId,
      },
    });

    await tx.income.create({
      data: {
        id: incomeId,
        organizationId,
        unitId,
        categoryId: incomeCategory.id,
        projectId,
        customerName: "Klient Sp. z o.o.",
        documentNumber: "FS/1/2026",
        documentDate: new Date("2026-11-20T00:00:00.000Z"),
        currency: "PLN",
        createdByAccountId: accountId,
        updatedByAccountId: accountId,
        lines: {
          create: {
            id: uuidv7(),
            position: 1,
            netAmount: 2000n,
            vatRate: "RATE_23",
            vatAmount: 460n,
            grossAmount: 2460n,
            netAmountPln: 2000n,
            vatAmountPln: 460n,
            grossAmountPln: 2460n,
          },
        },
      },
    });
    await tx.incomeDocument.create({
      data: {
        id: incomeDocId,
        organizationId,
        incomeId,
        fileName: "sprzedaz.pdf",
        contentType: "application/pdf",
        sizeBytes: PDF_BYTES.byteLength,
        sha256: "b".repeat(64),
        storageKey: incomeDocKey,
        uploadedByAccountId: accountId,
      },
    });

    await tx.budget.create({
      data: {
        id: budgetId,
        organizationId,
        unitId,
        categoryId: expenseCategory.id,
        period: "QUARTER",
        periodStart: new Date("2026-10-01T00:00:00.000Z"),
        amount: 100_000n,
        createdByAccountId: accountId,
        updatedByAccountId: accountId,
      },
    });
    await tx.budgetAlert.create({
      data: {
        id: alertId,
        organizationId,
        budgetId,
        threshold: 80,
        spentAmount: 85_000n,
        budgetAmount: 100_000n,
      },
    });
    await tx.inboxItem.create({
      data: {
        id: uuidv7(),
        organizationId,
        recipientAccountId: accountId,
        kind: "BUDGET_THRESHOLD",
        budgetAlertId: alertId,
      },
    });
    await tx.organizationSettings.create({ data: { organizationId, monoriseInvoicesEnabled: false } });
  });

  await db.documentOrganization.createMany({ data: [{ organizationId }], skipDuplicates: true });
  await db.session.create({
    data: { id: uuidv7(), accountId, organizationId, expiresAt: at("2027-01-01T00:00:00"), data: "zaszyfrowane" },
  });
  await db.monoriseInvoiceImport.create({
    // Odległy termin, żeby faktury nie wzięło pobieranie z testów `monorise-invoices.test.ts`
    data: { invoiceId: uuidv7(), organizationId, nextAttemptAt: new Date("2032-12-31T00:00:00.000Z") },
  });
  const removalRequestId = uuidv7();
  await db.personRemoval.create({
    data: {
      requestId: removalRequestId,
      organizationId,
      employeeId: uuidv7(),
      accountId: uuidv7(),
      // Potwierdzone i z przyszłym terminem, żeby nie podjęły go pętle z innych testów
      retainedUntil: new Date("2032-12-31T00:00:00.000Z"),
      confirmedAt: at("2026-12-22T10:00:00"),
    },
  });
  await db.personRemovalFile.create({
    data: {
      storageKey: `${expenseDocumentsPrefix(organizationId)}${uuidv7()}/${uuidv7()}`,
      requestId: removalRequestId,
      organizationId,
    },
  });

  return { expenseId, expenseCategoryId, incomeId, budgetId, alertId, expenseDocKey, incomeDocKey, orphanKey };
}

/** Liczba wierszy firmy w każdej tabeli bazy z kolumną `organization_id`, widziana w trybie podanym w `run`. */
async function countRows(
  organizationId: string,
  run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>,
): Promise<Record<string, number>> {
  const tables = await getDb().$queryRaw<{ schema: string; name: string }[]>`
    SELECT c.table_schema AS "schema", c.table_name AS "name"
    FROM information_schema.columns c
    WHERE c.column_name = 'organization_id' AND c.table_schema IN ('public', 'auth')
    ORDER BY c.table_name`;
  return run(async (tx) => {
    const counts: Record<string, number> = {};
    for (const { schema, name } of tables) {
      const [row] = await tx.$queryRawUnsafe<{ count: number }[]>(
        `SELECT count(*)::int AS "count" FROM "${schema}"."${name}" WHERE "organization_id" = $1::uuid`,
        organizationId,
      );
      counts[name] = row!.count;
    }
    return counts;
  });
}

const removedCompanyRows = (organizationId: string) =>
  countRows(organizationId, (fn) => withCompanyRemoval(getDb(), organizationId, fn));

/** Wiersze firmy Beta widziane przez Olę, bez kolejki plików: opróżniają ją pętle z innych testów, wspólne dla firm. */
async function betaRows() {
  const db = getDb();
  const rls = await withUser(db, ola, async (tx) => ({
    expenseCategories: await tx.expenseCategory.count(),
    expenses: await tx.expense.count(),
    expenseLines: await tx.expenseLine.count(),
    expenseEvents: await tx.expenseEvent.count(),
    expenseDocuments: await tx.expenseDocument.count(),
    incomeCategories: await tx.incomeCategory.count(),
    incomes: await tx.income.count(),
    incomeLines: await tx.incomeLine.count(),
    incomeDocuments: await tx.incomeDocument.count(),
    budgets: await tx.budget.count(),
    budgetAlerts: await tx.budgetAlert.count(),
    inboxItems: await tx.inboxItem.count(),
    organizationSettings: await tx.organizationSettings.count(),
    kivotasksProjects: await tx.kivotasksProject.count(),
    laborCostParts: await tx.laborCostPart.count(),
    laborCostMonths: await tx.laborCostMonth.count(),
  }));
  return {
    ...rls,
    documentOrganizations: await db.documentOrganization.count({ where: { organizationId: beta.id } }),
    sessions: await db.session.count({ where: { organizationId: beta.id } }),
    personRemovals: await db.personRemoval.count({ where: { organizationId: beta.id } }),
    monoriseInvoiceImports: await db.monoriseInvoiceImport.count({ where: { organizationId: beta.id } }),
  };
}

const keysForOrganization = (organizationId: string) =>
  [...memoryObjects.keys()]
    .filter(
      (key) =>
        key.startsWith(expenseDocumentsPrefix(organizationId)) || key.startsWith(incomeDocumentsPrefix(organizationId)),
    )
    .sort();

describe("usunięcie danych firmy", () => {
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

  beforeEach(async () => {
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
    piotr = addPerson(beta, "Piotr", "Obcy");
    acmeSeed = await addRecords(anna, jan, acmeUnitId);
    betaSeed = await addRecords(ola, piotr, betaUnitId);
  });

  afterEach(async () => {
    for (const { id } of [acme, beta]) {
      await deleteCompanyData(getDb(), { organizationId: id, requestId: uuidv7() });
    }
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

  it("usuwa wszystkie wiersze i pliki firmy oraz potwierdza to w Core, a dane innej firmy zostawia", async () => {
    const before = await betaRows();
    expect(Object.values(before).every((count) => count >= 1)).toBe(true);
    const betaFilesBefore = keysForOrganization(beta.id);
    expect(betaFilesBefore).toEqual([betaSeed.expenseDocKey, betaSeed.orphanKey, betaSeed.incomeDocKey].sort());
    expect(keysForOrganization(acme.id)).toHaveLength(3);
    const { id } = fakeCore.requestDataDeletion(acme.id);

    await createFynraFinanceDataDeletions().runOnce();

    const { company_removals: markers, ...rows } = await removedCompanyRows(acme.id);
    expect(markers).toBe(1);
    expect(Object.keys(rows)).toHaveLength(DELETED_MODELS.length);
    expect(rows).toEqual(Object.fromEntries(Object.keys(rows).map((name) => [name, 0])));
    expect(keysForOrganization(acme.id)).toEqual([]);
    expect(keysForOrganization(beta.id)).toEqual(betaFilesBefore);
    expect(fakeCore.dataRequests(acme.id)).toMatchObject([
      { id, products: [{ product: "fynrafinance", status: "COMPLETED", retention: null }] },
    ]);
    expect(await betaRows()).toEqual(before);
  });

  it("powtórzone zlecenie kończy się powodzeniem, a spóźnione zdarzenia niczego nie odtwarzają", async () => {
    await deleteCompanyData(getDb(), { organizationId: acme.id, requestId: uuidv7() });
    await deleteCompanyData(getDb(), { organizationId: acme.id, requestId: uuidv7() });

    const consumer = createCoreEventConsumer(getDb());
    fakeCore.anonymizeEmployee(acme.id, anna.employeeId);
    const page = await getMachineCoreClient().listProductEvents({ path: { productKey: "fynrafinance" }, query: {} });
    for (const event of page.items) await consumer.handle(event);

    const { company_removals: _marker, ...rows } = await removedCompanyRows(acme.id);
    expect(Object.values(rows).every((count) => count === 0)).toBe(true);
  });

  it("czeka na zapis zdarzenia, które już trwa", async () => {
    let finishEvent = () => {};
    const eventPaused = new Promise<void>((resolve) => (finishEvent = resolve));
    let eventStarted = () => {};
    const started = new Promise<void>((resolve) => (eventStarted = resolve));
    const event = getDb().$transaction(async (tx) => {
      expect(await isCompanyRemoved(tx, acme.id)).toBe(false);
      eventStarted();
      await eventPaused;
    });
    await started;
    let marked = false;
    const marking = markCompanyRemoved(getDb(), { organizationId: acme.id, requestId: uuidv7() }).then(() => {
      marked = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(marked).toBe(false);
    finishEvent();
    await Promise.all([event, marking]);
    expect(await getDb().$transaction((tx) => isCompanyRemoved(tx, acme.id))).toBe(true);
  });

  it("baza nie usuwa danych firmy bez zlecenia ani danych innej firmy i blokuje zapis w trybie usuwania", async () => {
    // Bez wpisu w company_removals tryb usuwania niczego nie widzi w tabelach z RLS
    const {
      document_organizations: _docOrgs,
      monorise_invoice_imports: _invoiceImports,
      person_removal_files: _removalFiles,
      person_removals: _removals,
      sessions: _sessions,
      ...hidden
    } = await removedCompanyRows(acme.id);
    expect(Object.values(hidden).every((count) => count === 0)).toBe(true);
    expect(await withCompanyRemoval(getDb(), acme.id, (tx) => tx.expense.deleteMany())).toEqual({ count: 0 });
    expect(await withCompanyRemoval(getDb(), acme.id, (tx) => tx.expenseCategory.deleteMany())).toEqual({ count: 0 });
    await expect(
      withCompanyRemoval(getDb(), acme.id, (tx) => tx.personRemoval.deleteMany({ where: { organizationId: acme.id } })),
    ).rejects.toThrow(/znika tylko razem z firmą/);

    await markCompanyRemoved(getDb(), { organizationId: acme.id, requestId: uuidv7() });
    const before = await betaRows();
    await withCompanyRemoval(getDb(), acme.id, async (tx) => {
      expect(await tx.expense.deleteMany({ where: { organizationId: beta.id } })).toEqual({ count: 0 });
      expect(await tx.expenseCategory.deleteMany({ where: { organizationId: beta.id } })).toEqual({ count: 0 });
      // Tryb usuwania niczego nie zmienia ani nie dopisuje
      expect(await tx.expense.updateMany({ data: { description: "zmiana" } })).toEqual({ count: 0 });
      expect(await tx.expenseCategory.updateMany({ data: { active: false } })).toEqual({ count: 0 });
    });
    await expect(
      withCompanyRemoval(getDb(), acme.id, (tx) =>
        tx.expenseCategory.create({ data: { id: uuidv7(), organizationId: acme.id, name: "Nowa" } }),
      ),
    ).rejects.toThrow();
    expect(await betaRows()).toEqual(before);

    // Zwykły użytkownik nadal nie usuwa rozliczonego wydatku, zdarzeń, ostrzeżeń, skrzynki, ustawień ani zleceń
    expect(await withUser(getDb(), anna, (tx) => tx.expense.deleteMany({ where: { id: acmeSeed.expenseId } }))).toEqual(
      { count: 0 },
    );
    expect(await withUser(getDb(), anna, (tx) => tx.expenseEvent.deleteMany())).toEqual({ count: 0 });
    expect(await withUser(getDb(), anna, (tx) => tx.budgetAlert.deleteMany())).toEqual({ count: 0 });
    expect(await withUser(getDb(), anna, (tx) => tx.inboxItem.deleteMany())).toEqual({ count: 0 });
    expect(await withUser(getDb(), anna, (tx) => tx.organizationSettings.deleteMany())).toEqual({ count: 0 });
    await expect(getDb().personRemoval.deleteMany({ where: { organizationId: acme.id } })).rejects.toThrow(
      /znika tylko razem z firmą/,
    );
  });

  it("zna każdą tabelę, a każda tabela z RLS pozwala na usunięcie firmy", async () => {
    expect([...DELETED_MODELS, ...Object.keys(KEPT_MODELS)].sort()).toEqual(Object.keys(Prisma.ModelName).sort());
    const unprotected = await getDb().$queryRaw<{ name: string }[]>`
      SELECT c.relname AS "name" FROM pg_class c
      WHERE c.relrowsecurity
        AND (SELECT count(*) FROM pg_policy p
             WHERE p.polrelid = c.oid AND p.polname IN ('company_removal_select', 'company_removal_delete')) <> 2`;
    expect(unprotected).toEqual([]);
  });
});
