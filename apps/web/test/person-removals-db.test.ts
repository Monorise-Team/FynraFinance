/**
 * K-26 (ADR-0120): usunięcie danych osoby po zdarzeniu z Core, kolejka plików S3, zatrzymanie dokumentów
 * wydatków do końca okresu przechowywania (jak `documentRetentionUntil`) i potwierdzenie w Core. Prawdziwy PostgreSQL z RLS i atrapa Core.
 */
import { uuidv7 } from "@monorise-team/events";
import { createFakeCore, type FakeCore, type FakeOrganizationBuilder } from "@monorise-team/testing";
import { applyPersonRemovalScope, ensureDefaultExpenseCategories, withUser, type Tx } from "@fynrafinance/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getMachineCoreClient, resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { invalidateDirectoryCache } from "@/server/core-directory";
import { CORE_DATA_REQUESTS_WRITE_SCOPE, CORE_MACHINE_SCOPES, CORE_USAGE_REPORT_SCOPE } from "@/server/core-machine";
import { getDb } from "@/server/db";
import { createCoreEventConsumer } from "@/server/event-feed";
import { setFileStorageForTests } from "@/server/file-storage";
import { invalidatePermissionCache } from "@/server/permissions";
import { createFynraFinancePersonRemovals, createPersonRemovalStore } from "@/server/person-removals";
import { resetStorageLimitForTests } from "@/server/storage-limit";

const FAKE_CORE_URL = "http://core.person-removals.test";
const CLIENT = { clientId: "fynrafinance-web", clientSecret: "sekret-klienta-tylko-do-testow" };
const PDF_BYTES = new TextEncoder().encode("%PDF-1.4\n%test\n");
const at = (value: string) => new Date(`${value}Z`);

interface Person {
  organizationId: string;
  accountId: string;
  employeeId: string;
}

interface SeededData {
  categoryId: string;
  unitId: string;
  draftId: string;
  draftStorageKey: string;
  rejectedId: string;
  rejectedStorageKey: string;
  settledId: string;
  settledStorageKey: string;
  inboxItemId: string;
  sessionId: string;
}

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let unitId: string;
let anna: Person;
let jan: Person;
const memoryObjects = new Map<string, { bytes: Uint8Array; contentType: string }>();

const addPerson = (firstName: string, lastName: string): Person => {
  const { accountId, employeeId } = acme.addEmployee({ firstName, lastName, products: ["fynrafinance"] });
  return { organizationId: acme.id, accountId, employeeId };
};

function setupMemoryStorage(options: { failDelete?: Error } = {}): void {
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
      if (options.failDelete) throw options.failDelete;
      memoryObjects.delete(key);
    },
    async listObjects(prefix) {
      return { keys: [...memoryObjects.keys()].filter((key) => key.startsWith(prefix)).sort() };
    },
  });
}

function storeDocument(organizationId: string, expenseId: string, fileName: string, uploaderAccountId: string) {
  const id = uuidv7();
  const storageKey = `expenses/${organizationId}/${expenseId}/${id}`;
  memoryObjects.set(storageKey, { bytes: PDF_BYTES, contentType: "application/pdf" });
  return {
    id,
    organizationId,
    expenseId,
    fileName,
    contentType: "application/pdf",
    sizeBytes: PDF_BYTES.byteLength,
    sha256: "a".repeat(64),
    storageKey,
    uploadedByAccountId: uploaderAccountId,
  };
}

async function ensureCategory(person: Person): Promise<string> {
  return withUser(getDb(), person, async (tx) => {
    await ensureDefaultExpenseCategories(tx, person.organizationId);
    return (await tx.expenseCategory.findFirstOrThrow({ orderBy: { position: "asc" } })).id;
  });
}

async function createDraftWithDoc(person: Person, categoryId: string, fileName: string) {
  const draftId = uuidv7();
  const doc = storeDocument(person.organizationId, draftId, fileName, person.accountId);
  await withUser(getDb(), person, async (tx) => {
    await tx.expense.create({
      data: {
        id: draftId,
        organizationId: person.organizationId,
        accountId: person.accountId,
        employeeId: person.employeeId,
        unitId,
        categoryId,
        merchantName: "Księgarnia",
        documentDate: new Date("2026-11-10"),
        description: "Szkic notatki",
        status: "DRAFT",
        lines: {
          create: {
            id: uuidv7(),
            position: 1,
            description: "Książka",
            netAmount: 10_000n,
            vatRate: "RATE_23",
            vatAmount: 2_300n,
            grossAmount: 12_300n,
            netAmountPln: 10_000n,
            vatAmountPln: 2_300n,
            grossAmountPln: 12_300n,
          },
        },
        events: {
          create: { id: uuidv7(), actorAccountId: person.accountId, type: "CREATED" },
        },
      },
    });
    await tx.expenseDocument.create({ data: doc });
  });
  return { expenseId: draftId, storageKey: doc.storageKey, fileName: doc.fileName };
}

/** Szkic, odrzucony wydatek (oba z dokumentem), rozliczona faktura z 27.11.2026 z historią, skrzynka i sesja. */
async function addRecords(person: Person, other: Person, label: string): Promise<SeededData> {
  const db = getDb();
  const categoryId = await ensureCategory(person);

  const draft = await createDraftWithDoc(person, categoryId, `szkic-${label}.pdf`);

  const rejectedId = uuidv7();
  const rejectedDoc = storeDocument(person.organizationId, rejectedId, `odrzucony-${label}.pdf`, person.accountId);
  await withUser(db, person, async (tx) => {
    await tx.expense.create({
      data: {
        id: rejectedId,
        organizationId: person.organizationId,
        accountId: person.accountId,
        employeeId: person.employeeId,
        unitId,
        categoryId,
        merchantName: "Sklep Papierniczy",
        documentNumber: `ODR/${label}`,
        documentDate: new Date("2026-11-12"),
        description: `Opis odrzuconego ${label}`,
        status: "SUBMITTED",
        submittedAt: at("2026-11-12T08:00:00"),
        lines: {
          create: {
            id: uuidv7(),
            position: 1,
            description: "Tonery",
            netAmount: 20_000n,
            vatRate: "RATE_23",
            vatAmount: 4_600n,
            grossAmount: 24_600n,
            netAmountPln: 20_000n,
            vatAmountPln: 4_600n,
            grossAmountPln: 24_600n,
          },
        },
        events: {
          create: [
            { id: uuidv7(), actorAccountId: person.accountId, type: "CREATED" },
            { id: uuidv7(), actorAccountId: person.accountId, type: "SUBMITTED" },
          ],
        },
      },
    });
    await tx.expenseDocument.create({ data: rejectedDoc });
  });
  await withUser(db, other, async (tx) => {
    await tx.expense.update({
      where: { id: rejectedId },
      data: {
        status: "REJECTED",
        decidedByAccountId: other.accountId,
        decidedAt: at("2026-11-13T09:00:00"),
        rejectionReason: `Brak pieczątki ${label}`,
      },
    });
    await tx.expenseEvent.create({
      data: {
        id: uuidv7(),
        organizationId: person.organizationId,
        expenseId: rejectedId,
        actorAccountId: other.accountId,
        type: "REJECTED",
        note: `Brak pieczątki ${label}`,
      },
    });
  });

  const settledId = uuidv7();
  const settledDoc = storeDocument(person.organizationId, settledId, `faktura-${label}.pdf`, person.accountId);
  await withUser(db, person, async (tx) => {
    await tx.expense.create({
      data: {
        id: settledId,
        organizationId: person.organizationId,
        accountId: person.accountId,
        employeeId: person.employeeId,
        unitId,
        categoryId,
        merchantName: "Hotel Gdańsk",
        documentNumber: `FV/11/2026/${label}`,
        documentDate: new Date("2026-11-27"),
        description: `Delegacja ${label} do Gdańska`,
        status: "SUBMITTED",
        submittedAt: at("2026-11-28T08:00:00"),
        lines: {
          create: {
            id: uuidv7(),
            position: 1,
            description: `Nocleg ${label}`,
            netAmount: 50_000n,
            vatRate: "RATE_23",
            vatAmount: 11_500n,
            grossAmount: 61_500n,
            netAmountPln: 50_000n,
            vatAmountPln: 11_500n,
            grossAmountPln: 61_500n,
          },
        },
        events: {
          create: [
            { id: uuidv7(), actorAccountId: person.accountId, type: "CREATED" },
            { id: uuidv7(), actorAccountId: person.accountId, type: "SUBMITTED" },
          ],
        },
      },
    });
    await tx.expenseDocument.create({ data: settledDoc });
  });
  await withUser(db, other, async (tx) => {
    await tx.expenseEvent.create({
      data: {
        id: uuidv7(),
        organizationId: person.organizationId,
        expenseId: settledId,
        actorAccountId: other.accountId,
        type: "REJECTED",
        note: `Dopisz cel wyjazdu ${label}`,
      },
    });
    await tx.expenseEvent.create({
      data: {
        id: uuidv7(),
        organizationId: person.organizationId,
        expenseId: settledId,
        actorAccountId: other.accountId,
        type: "RATE_CHANGED",
        note: "4,2000 → 4,3000",
      },
    });
    await tx.expense.update({
      where: { id: settledId },
      data: {
        status: "APPROVED",
        decidedByAccountId: other.accountId,
        decidedAt: at("2026-11-29T09:00:00"),
      },
    });
    await tx.expenseEvent.create({
      data: {
        id: uuidv7(),
        organizationId: person.organizationId,
        expenseId: settledId,
        actorAccountId: other.accountId,
        type: "APPROVED",
      },
    });
    await tx.expense.update({
      where: { id: settledId },
      data: {
        status: "SETTLED",
        settledByAccountId: other.accountId,
        settledAt: at("2026-11-30T10:00:00"),
      },
    });
    await tx.expenseEvent.create({
      data: {
        id: uuidv7(),
        organizationId: person.organizationId,
        expenseId: settledId,
        actorAccountId: other.accountId,
        type: "SETTLED",
      },
    });
  });

  const inboxItemId = uuidv7();
  await withUser(db, other, async (tx) => {
    const budgetId = uuidv7();
    const alertId = uuidv7();
    await tx.budget.create({
      data: {
        id: budgetId,
        organizationId: person.organizationId,
        unitId: uuidv7(),
        categoryId: null,
        period: "YEAR",
        periodStart: new Date("2026-01-01"),
        amount: 100_000n,
        createdByAccountId: other.accountId,
        updatedByAccountId: other.accountId,
      },
    });
    await tx.budgetAlert.create({
      data: {
        id: alertId,
        organizationId: person.organizationId,
        budgetId,
        threshold: 80,
        spentAmount: 90_000n,
        budgetAmount: 100_000n,
      },
    });
    await tx.inboxItem.createMany({
      data: [
        {
          id: inboxItemId,
          organizationId: person.organizationId,
          recipientAccountId: person.accountId,
          kind: "BUDGET_THRESHOLD",
          budgetAlertId: alertId,
        },
      ],
    });
  });

  const sessionId = uuidv7();
  await db.session.create({
    data: {
      id: sessionId,
      accountId: person.accountId,
      organizationId: person.organizationId,
      expiresAt: at("2027-01-01T00:00:00"),
      data: "zaszyfrowane",
    },
  });

  return {
    categoryId,
    unitId,
    draftId: draft.expenseId,
    draftStorageKey: draft.storageKey,
    rejectedId,
    rejectedStorageKey: rejectedDoc.storageKey,
    settledId,
    settledStorageKey: settledDoc.storageKey,
    inboxItemId,
    sessionId,
  };
}

/** Wszystko, co FynraFinance ma o osobie, widziane w jej firmie. */
async function recordsOf(person: Person) {
  const db = getDb();
  const expenseData = await withUser(db, person, async (tx) => {
    const expenses = await tx.expense.findMany({
      where: { accountId: person.accountId },
      include: {
        lines: {
          orderBy: { position: "asc" },
          select: {
            description: true,
            netAmount: true,
            vatAmount: true,
            grossAmount: true,
            netAmountPln: true,
            vatAmountPln: true,
            grossAmountPln: true,
          },
        },
        documents: { select: { storageKey: true } },
        events: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { type: true, note: true } },
      },
      orderBy: [{ status: "asc" }, { id: "asc" }],
    });
    const inboxCount = await tx.inboxItem.count({ where: { recipientAccountId: person.accountId } });
    return { expenses, inboxCount };
  });
  const sessions = await db.session.count({ where: { accountId: person.accountId } });
  return { ...expenseData, sessions };
}

/** Core usuwa dane osoby, a FynraFinance odbiera zdarzenie z kanału. */
async function removeInCore(employeeId: string) {
  const request = fakeCore.anonymizeEmployee(acme.id, employeeId);
  const page = await getMachineCoreClient().listProductEvents({ path: { productKey: "fynrafinance" }, query: {} });
  const event = page.items.find(
    (item) => item.type === "organization.employee.anonymized" && item.resourceId === employeeId,
  );
  if (!event) throw new Error("Atrapa Core nie wysłała zdarzenia");
  const consumer = createCoreEventConsumer(getDb());
  await consumer.handle(event);
  return { request, repeat: () => consumer.handle(event) };
}

const removals = (now: string) => createFynraFinancePersonRemovals({ now: () => at(now).getTime() });

/** Jedna transakcja usuwania danych, jak w produkcji, ale z dowolnym zapytaniem. */
const asRemoval = (person: Person, work: (tx: Tx) => Promise<unknown>) =>
  getDb().$transaction(async (tx) => {
    await applyPersonRemovalScope(tx, person.organizationId, person.accountId);
    return work(tx);
  });

const coreProduct = (requestId: string) =>
  fakeCore.dataRequests(acme.id).find(({ id }) => id === requestId)?.products[0];

beforeAll(async () => {
  fakeCore = await createFakeCore({
    issuer: FAKE_CORE_URL,
    coreApiUrl: FAKE_CORE_URL,
    now: () => at("2026-12-22T10:00:00"),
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
  fakeCore.resetEvents();
  memoryObjects.clear();
  setupMemoryStorage();
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  setCoreRetryForTests(false);
  invalidateDirectoryCache();
  invalidatePermissionCache();
  resetMachineCoreTokenCache();
  resetStorageLimitForTests();
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeCore.fetch);
  acme = fakeCore.organization({ name: "Acme", domain: "acme.test" });
  acme.grantEntitlement("fynrafinance");
  unitId = acme.addUnit({ name: "Oddział Kraków", type: "BRANCH" }).id;
  anna = addPerson("Anna", "Nowak");
  jan = addPerson("Jan", "Kowalski");
});

afterEach(async () => {
  await getDb().session.deleteMany({ where: { organizationId: acme.id } });
  // Niepotwierdzone zlecenia podjęłaby pętla w kolejnym teście
  await getDb().personRemovalFile.deleteMany({ where: { organizationId: acme.id } });
  await getDb().personRemoval.updateMany({ where: { organizationId: acme.id }, data: { confirmedAt: new Date() } });
  setFileStorageForTests(null);
  resetStorageLimitForTests();
  invalidateDirectoryCache();
  invalidatePermissionCache();
  resetMachineCoreTokenCache();
  setCoreRetryForTests();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("Usunięcie danych osoby", () => {
  it("usuwa szkic, odrzucony wydatek, skrzynkę i sesję, a fakturę trzyma do 31.12.2032 i potem czyści opisy oraz plik", async () => {
    const janData = await addRecords(jan, anna, "jan");
    const annaData = await addRecords(anna, jan, "anna");
    const annaBefore = await recordsOf(anna);

    const { request, repeat } = await removeInCore(jan.employeeId);
    await repeat();

    // Od razu po zdarzeniu: szkic, odrzucony wydatek, skrzynka i sesja znikają; faktura zostaje bez notatki REJECTED.
    const afterImmediate = await recordsOf(jan);
    expect(afterImmediate.inboxCount).toBe(0);
    expect(afterImmediate.sessions).toBe(0);
    expect(afterImmediate.expenses).toHaveLength(1);
    const settledAfterImmediate = afterImmediate.expenses[0]!;
    expect(settledAfterImmediate).toMatchObject({
      id: janData.settledId,
      status: "SETTLED",
      merchantName: "Hotel Gdańsk",
      documentNumber: "FV/11/2026/jan",
      description: "Delegacja jan do Gdańska",
      rejectionReason: null,
      unitId,
      categoryId: janData.categoryId,
      documents: [{ storageKey: janData.settledStorageKey }],
      lines: [
        {
          description: "Nocleg jan",
          netAmount: 50_000n,
          vatAmount: 11_500n,
          grossAmount: 61_500n,
          netAmountPln: 50_000n,
          vatAmountPln: 11_500n,
          grossAmountPln: 61_500n,
        },
      ],
    });
    expect(settledAfterImmediate.events.find((event) => event.type === "REJECTED")?.note).toBeNull();
    expect(settledAfterImmediate.events.find((event) => event.type === "RATE_CHANGED")?.note).toBe("4,2000 → 4,3000");

    // Dane i pliki Anny bez zmian
    expect(await recordsOf(anna)).toEqual(annaBefore);
    expect(memoryObjects.has(annaData.draftStorageKey)).toBe(true);
    expect(memoryObjects.has(annaData.rejectedStorageKey)).toBe(true);
    expect(memoryObjects.has(annaData.settledStorageKey)).toBe(true);

    // Pętla w tle usuwa pliki szkicu i odrzuconego, zostawia plik faktury i potwierdza w Core termin 2032-12-31.
    await removals("2026-12-22T10:00:00").runOnce();
    expect(memoryObjects.has(janData.draftStorageKey)).toBe(false);
    expect(memoryObjects.has(janData.rejectedStorageKey)).toBe(false);
    expect(memoryObjects.has(janData.settledStorageKey)).toBe(true);
    expect(coreProduct(request.id)).toMatchObject({
      status: "COMPLETED",
      retention: { reason: "ACCOUNTING_DOCUMENTS", until: "2032-12-31" },
    });

    // Ostatni dzień terminu: plik i opisy nadal istnieją.
    await removals("2032-12-31T10:00:00").runOnce();
    expect(memoryObjects.has(janData.settledStorageKey)).toBe(true);
    expect((await recordsOf(jan)).expenses[0]?.description).toBe("Delegacja jan do Gdańska");

    // Dzień po terminie: plik i opisy znikają, kwoty zostają, a Core dostaje retention: null.
    await removals("2033-01-01T10:00:00").runOnce();
    const afterPurge = await recordsOf(jan);
    expect(memoryObjects.has(janData.settledStorageKey)).toBe(false);
    expect(afterPurge.expenses).toHaveLength(1);
    expect(afterPurge.expenses[0]).toMatchObject({
      id: janData.settledId,
      status: "SETTLED",
      merchantName: "Hotel Gdańsk",
      documentNumber: null,
      description: null,
      unitId,
      categoryId: janData.categoryId,
      documents: [],
      lines: [
        {
          description: null,
          netAmount: 50_000n,
          vatAmount: 11_500n,
          grossAmount: 61_500n,
          netAmountPln: 50_000n,
          vatAmountPln: 11_500n,
          grossAmountPln: 61_500n,
        },
      ],
    });
    expect(afterPurge.expenses[0]?.events.every((event) => event.note === null)).toBe(true);
    expect(coreProduct(request.id)).toMatchObject({ status: "COMPLETED", retention: null });
    expect(await recordsOf(anna)).toEqual(annaBefore);
    expect(memoryObjects.has(annaData.settledStorageKey)).toBe(true);
  });

  it("nie potwierdza w Core przy awarii magazynu plików, a po naprawie usuwa plik i potwierdza", async () => {
    const categoryId = await ensureCategory(jan);
    const draft = await createDraftWithDoc(jan, categoryId, "tajny-szkic-jana.pdf");
    const { request } = await removeInCore(jan.employeeId);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    setupMemoryStorage({ failDelete: new Error("S3 niedostępne") });

    await removals("2026-12-22T10:00:00").runOnce();
    expect(memoryObjects.has(draft.storageKey)).toBe(true);
    expect(await getDb().personRemovalFile.count({ where: { requestId: request.id } })).toBe(1);
    expect(coreProduct(request.id)).toMatchObject({ status: "PENDING", retention: null });
    expect(warnSpy).toHaveBeenCalled();
    const logged = warnSpy.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain(draft.storageKey);
    expect(logged).not.toContain(draft.fileName);
    expect(logged).not.toContain(jan.accountId);
    expect(logged).not.toContain(jan.employeeId);

    setupMemoryStorage();
    await removals("2026-12-22T10:05:00").runOnce();
    expect(memoryObjects.has(draft.storageKey)).toBe(false);
    expect(await getDb().personRemovalFile.count({ where: { requestId: request.id } })).toBe(0);
    expect(coreProduct(request.id)).toMatchObject({ status: "COMPLETED", retention: null });
  });

  it("dla osoby bez konta i osoby tylko ze szkicem od razu wysyła retention: null", async () => {
    const withoutAccount = acme.addEmployee({ firstName: "Piotr", lastName: "BezKonta", createAccount: false });
    const noAccountRemoval = await removeInCore(withoutAccount.employeeId);

    const categoryId = await ensureCategory(jan);
    const draft = await createDraftWithDoc(jan, categoryId, "jedyny-szkic.pdf");
    const draftOnlyRemoval = await removeInCore(jan.employeeId);

    await removals("2026-12-22T10:00:00").runOnce();
    expect(memoryObjects.has(draft.storageKey)).toBe(false);
    expect(coreProduct(noAccountRemoval.request.id)).toMatchObject({ status: "COMPLETED", retention: null });
    expect(coreProduct(draftOnlyRemoval.request.id)).toMatchObject({ status: "COMPLETED", retention: null });

    const waiting = await createPersonRemovalStore(getDb()).listUnconfirmed();
    expect(
      waiting.some(
        ({ requestId }) => requestId === noAccountRemoval.request.id || requestId === draftOnlyRemoval.request.id,
      ),
    ).toBe(false);
  });
});

describe("Baza chroni wydatki, skrzynkę i notatki historii podczas usuwania danych", () => {
  it("blokuje obejście bez zlecenia, usunięcie rozliczonego wydatku i podmianę notatki na inny tekst", async () => {
    const janData = await addRecords(jan, anna, "jan");
    const annaData = await addRecords(anna, jan, "anna");
    const db = getDb();

    // Bez zlecenia ustawienie transakcji usuwania nic nie daje (nawet dla szkicu, skrzynki i notatki).
    await asRemoval(jan, async (tx) => {
      expect((await tx.expense.deleteMany({ where: { id: janData.draftId } })).count).toBe(0);
      expect((await tx.expense.deleteMany({ where: { id: janData.rejectedId } })).count).toBe(0);
      expect((await tx.expense.deleteMany({ where: { id: janData.settledId } })).count).toBe(0);
      expect((await tx.inboxItem.deleteMany({ where: { id: janData.inboxItemId } })).count).toBe(0);
      expect(
        (await tx.expenseEvent.updateMany({ where: { expenseId: janData.settledId }, data: { note: null } })).count,
      ).toBe(0);
    });

    // W zwykłej transakcji notatki historii nie da się wyczyścić ani usunąć wpisu skrzynki.
    await withUser(db, jan, async (tx) => {
      expect(
        (await tx.expenseEvent.updateMany({ where: { expenseId: janData.settledId }, data: { note: null } })).count,
      ).toBe(0);
      expect((await tx.inboxItem.deleteMany({ where: { id: janData.inboxItemId } })).count).toBe(0);
    });
    await withUser(db, anna, async (tx) => {
      expect(
        (await tx.expenseEvent.updateMany({ where: { expenseId: janData.settledId }, data: { note: null } })).count,
      ).toBe(0);
    });

    // Po zleceniu usunięcia rozliczonego wydatku nadal nie da się usunąć, a notatki nie da się podmienić.
    await removeInCore(jan.employeeId);
    await asRemoval(jan, async (tx) => {
      expect((await tx.expense.deleteMany({ where: { id: janData.settledId } })).count).toBe(0);
      expect((await tx.expense.deleteMany({ where: { id: annaData.draftId } })).count).toBe(0);
      expect((await tx.expense.deleteMany({ where: { id: annaData.rejectedId } })).count).toBe(0);
      expect((await tx.inboxItem.deleteMany({ where: { id: annaData.inboxItemId } })).count).toBe(0);
    });
    await expect(
      asRemoval(jan, (tx) =>
        tx.expenseEvent.updateMany({ where: { expenseId: janData.settledId }, data: { note: "inny tekst" } }),
      ),
    ).rejects.toThrow();
    await expect(
      asRemoval(jan, (tx) =>
        tx.expenseEvent.updateMany({ where: { expenseId: janData.settledId }, data: { type: "APPROVED" } }),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});
