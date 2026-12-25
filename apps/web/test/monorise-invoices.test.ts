/**
 * Faktury za Monorise jako wydatki (K-20, ADR-0127) na prawdziwym PostgreSQL z RLS i atrapie `createFakeCore`:
 * od zdarzenia `billing.invoice.created` przez kolejkę i pobranie PDF do uzupełnienia, akceptacji i korekty.
 */
import type { CompanySettings, Expense, ExpenseListItem } from "@fynrafinance/contracts";
import { FYNRAFINANCE_PERMISSIONS } from "@fynrafinance/contracts";
import { uuidv7, withOrganizationSystem } from "@fynrafinance/db";
import { organizationUnitCreated } from "@monorise-team/events";
import {
  createFakeCore,
  type AddFakeInvoiceInput,
  type CreatedEmployeeWithAccount,
  type FakeCore,
  type FakeOrganizationBuilder,
} from "@monorise-team/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getMachineCoreClient, resetMachineCoreTokenCache, setCoreRetryForTests } from "@/server/core";
import { invalidateDirectoryCache } from "@/server/core-directory";
import {
  CORE_INVOICES_READ_SCOPE,
  CORE_MACHINE_SCOPES,
  CORE_PERMISSIONS_REGISTER_SCOPE,
  CORE_USAGE_REPORT_SCOPE,
} from "@/server/core-machine";
import { getDb } from "@/server/db";
import { createCoreEventConsumer } from "@/server/event-feed";
import { setFileStorageForTests } from "@/server/file-storage";
import { describeInvoice, INVOICE_IMPORT_MAX_AGE_DAYS, runMonoriseInvoiceImports } from "@/server/monorise-invoices";
import { invalidatePermissionCache } from "@/server/permissions";
import { resetStorageLimitForTests } from "@/server/storage-limit";
import { dispatchNextRoute } from "./helpers/api-routes";

const API = "http://fynra.localhost:3700";
const FAKE_CORE_URL = "http://core.invoices.test";
const NOTIFICATIONS_PATH = /^\/core\/v1\/organizations\/([^/]+)\/notifications$/;
const KEYS = FYNRAFINANCE_PERMISSIONS.keys;

let fakeCore: FakeCore;
let acme: FakeOrganizationBuilder;
let officeId: string;
let warehouseId: string;
let anna: CreatedEmployeeWithAccount;
let ewa: CreatedEmployeeWithAccount;
let janToken: string;
let annaToken: string;
let ewaToken: string;

const files = new Map<string, Uint8Array>();
let mails: { recipientAccountId: string; title: string; body: string }[] = [];

const titlesFor = (person: CreatedEmployeeWithAccount) =>
  mails.filter((mail) => mail.recipientAccountId === person.accountId).map((mail) => mail.title);

/** Core z atrapy, tylko e-maile zapisujemy zamiast wysyłać. */
const testFetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const request = input instanceof Request ? new Request(input.clone(), init) : new Request(input, init);
  const url = new URL(request.url);
  if (request.method === "POST" && NOTIFICATIONS_PATH.test(url.pathname)) {
    mails.push((await request.json()) as (typeof mails)[number]);
    return Response.json(
      {
        data: { id: crypto.randomUUID(), status: "QUEUED", skipReason: null },
        meta: { requestId: "req_mail" },
        error: null,
      },
      { status: 202 },
    );
  }
  return fakeCore.fetch(input, init);
}) as typeof fetch;

async function api<T>(token: string, method: string, path: string, body?: unknown) {
  const response = await dispatchNextRoute(
    new Request(`${API}/api/v1${path}`, {
      method,
      headers: {
        host: "fynra.localhost:3700",
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  const text = await response.text();
  const parsed = (text ? JSON.parse(text) : { data: null, error: null }) as {
    data: T;
    error: { code: string; message: string } | null;
  };
  return { status: response.status, data: parsed.data, error: parsed.error };
}

/** Podaje FynraFinance wszystkie zdarzenia z kanału Core, tak jak odpytywanie w tle. */
async function deliverEvents(): Promise<void> {
  const consumer = createCoreEventConsumer(getDb());
  const page = await getMachineCoreClient().listProductEvents({
    path: { productKey: "fynrafinance" },
    query: { limit: 100 },
  });
  for (const item of page.items) await consumer.handle(item);
}

async function receiveInvoices(): Promise<void> {
  await deliverEvents();
  await runMonoriseInvoiceImports();
}

async function addInvoice(input: AddFakeInvoiceInput = {}) {
  const invoice = fakeCore.addInvoice(acme.id, input);
  await receiveInvoices();
  return invoice;
}

const list = async (token: string, query = "scope=all") =>
  (await api<ExpenseListItem[]>(token, "GET", `/expenses?${query}`)).data;

async function findByNumber(token: string, number: string): Promise<Expense> {
  const item = (await list(token)).find((expense) => expense.documentNumber === number);
  expect(item, `brak wydatku ${number}`).toBeDefined();
  return (await api<Expense>(token, "GET", `/expenses/${item!.id}`)).data;
}

async function categoryId(name: string): Promise<string> {
  const { data } = await api<{ id: string; name: string }[]>(ewaToken, "GET", "/expense-categories");
  return data.find((category) => category.name === name)!.id;
}

/** Ewa wybiera jednostkę i kategorię, a potem składa fakturę, jak okno „Uzupełnij fakturę za Monorise”. */
async function complete(expenseId: string, unitId = officeId) {
  const software = await categoryId("Oprogramowanie");
  const updated = await api(ewaToken, "PATCH", `/expenses/${expenseId}`, { unitId, categoryId: software });
  expect(updated.status).toBe(200);
  const submitted = await api<Expense>(ewaToken, "POST", `/expenses/${expenseId}/submit`);
  expect(submitted.status).toBe(200);
  return submitted.data;
}

const setSwitch = (monoriseInvoices: boolean) =>
  api<CompanySettings>(ewaToken, "PATCH", "/settings", { monoriseInvoices });

const queued = () => getDb().monoriseInvoiceImport.findMany({ where: { organizationId: acme.id } });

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
          ...CORE_MACHINE_SCOPES.split(" "),
          CORE_INVOICES_READ_SCOPE,
          CORE_PERMISSIONS_REGISTER_SCOPE,
          CORE_USAGE_REPORT_SCOPE,
        ],
      },
    ],
  });
  setCoreRetryForTests({ attempts: 1, baseDelayMs: 1, maxDelayMs: 1 });
});

beforeEach(async () => {
  fakeCore.reset();
  mails = [];
  files.clear();
  process.env.CORE_AUTH_URL = FAKE_CORE_URL;
  process.env.CORE_API_URL = FAKE_CORE_URL;
  delete process.env.FYNRAFINANCE_CORE_JWKS;
  invalidatePermissionCache();
  invalidateDirectoryCache();
  resetMachineCoreTokenCache();
  resetStorageLimitForTests();
  // Przerwane uruchomienie nie może zostawić w kolejce cudzych faktur (testy usuwania firmy mają odległy termin)
  await getDb().monoriseInvoiceImport.deleteMany({ where: { nextAttemptAt: { lt: new Date("2030-01-01") } } });
  vi.spyOn(globalThis, "fetch").mockImplementation(testFetch);
  setFileStorageForTests({
    async putObject(key, body) {
      files.set(key, new Uint8Array(body));
    },
    async getObject(key) {
      const bytes = files.get(key);
      if (!bytes) throw new Error(`Brak pliku ${key}`);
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
  officeId = acme.addUnit({ name: "Biuro", type: "BRANCH" }).id;
  warehouseId = acme.addUnit({ name: "Magazyn", type: "BRANCH" }).id;
  const role = (name: string, permissions: string[]) => acme.addRole({ name, product: "fynrafinance", permissions }).id;
  const products = ["fynrafinance"];
  const jan = acme.addEmployee({ firstName: "Jan", lastName: "Kowalski", unitIds: [officeId], products });
  anna = acme.addEmployee({ firstName: "Anna", lastName: "Nowak", unitIds: [officeId], products });
  ewa = acme.addEmployee({ firstName: "Ewa", lastName: "Zielińska", products });
  acme.addUnitMember({ unitId: officeId, employeeId: anna.employeeId, role: "LEADER" });
  const office = { type: "UNIT", unitId: officeId } as const;
  acme.assignRole({
    accountId: jan.accountId,
    roleId: role("Pracownik", [KEYS["expenses.submit"], KEYS["entries.manage"]]),
    scope: office,
  });
  acme.assignRole({
    accountId: anna.accountId,
    roleId: role("Kierownik", [KEYS["expenses.submit"], KEYS["expenses.read"], KEYS["expenses.approve"]]),
    scope: office,
  });
  acme.assignRole({
    accountId: ewa.accountId,
    roleId: role("Księgowość", [KEYS["expenses.read"], KEYS["entries.manage"], KEYS["settings.manage"]]),
    scope: { type: "ORGANIZATION" },
  });
  janToken = await acme.signUserToken(jan.accountId, { audience: API });
  annaToken = await acme.signUserToken(anna.accountId, { audience: API });
  ewaToken = await acme.signUserToken(ewa.accountId, { audience: API });
});

afterEach(() => {
  setFileStorageForTests(null);
  vi.restoreAllMocks();
});

afterAll(async () => {
  setCoreRetryForTests();
  await getDb().$disconnect();
});

describe("faktury za Monorise jako wydatki (ADR-0127)", () => {
  it("pierwszą fakturę uzupełnia księgowość, a następne same trafiają do akceptacji", async () => {
    const first = await addInvoice({
      number: "FV/11/2026/001",
      issueDate: "2026-11-20",
      periodFrom: "2026-11-01",
      periodTo: "2026-11-30",
      vatLines: [
        { vatRate: "23", netMinor: 50_000, vatMinor: 11_500 },
        { vatRate: "8", netMinor: 9_880, vatMinor: 790 },
      ],
    });
    await addInvoice({ number: "FV/12/2026/001", issueDate: "2026-12-20" });
    // To samo zdarzenie drugi raz nie dodaje drugiego wydatku
    await receiveInvoices();

    const waiting = await list(ewaToken, "scope=all&toComplete=true");
    expect(waiting.map((item) => item.documentNumber).sort()).toEqual(["FV/11/2026/001", "FV/12/2026/001"]);
    const draft = await findByNumber(ewaToken, "FV/11/2026/001");
    expect(draft).toMatchObject({
      source: "MONORISE",
      status: "DRAFT",
      accountId: null,
      authorName: "Monorise",
      merchantName: first.seller.name,
      merchantTaxId: first.seller.taxId,
      ksefNumber: first.ksefNumber,
      documentDate: "2026-11-20",
      description: "Okres od 1.11.2026 do 30.11.2026",
      grossAmount: 72_170,
      correction: false,
      canEdit: true,
      canDelete: false,
    });
    expect(draft.lines.map((line) => [line.vatRate, line.netAmount, line.vatAmount])).toEqual([
      ["23", 50_000, 11_500],
      ["8", 9_880, 790],
    ]);
    expect(draft.documents).toMatchObject([
      { fileName: "Faktura FV-11-2026-001.pdf", contentType: "application/pdf", uploadedByAccountId: null },
    ]);
    expect(files.size).toBe(2);

    // Do uzupełnienia widzi je tylko osoba z entries.manage w całej firmie, a danych z faktury nikt nie zmieni
    expect(await list(janToken)).toEqual([]);
    expect(await list(annaToken)).toEqual([]);
    expect((await api(janToken, "PATCH", `/expenses/${draft.id}`, { unitId: officeId })).status).toBe(404);
    const changed = await api(ewaToken, "PATCH", `/expenses/${draft.id}`, { merchantName: "Inna firma" });
    expect([changed.status, changed.error?.message]).toEqual([
      422,
      "Przy fakturze za Monorise można zmienić tylko jednostkę i kategorię",
    ]);
    expect((await api(ewaToken, "DELETE", `/expenses/${draft.id}`)).status).toBe(403);

    // Ewa wybiera raz, a druga czekająca faktura dostaje to samo
    const submitted = await complete(draft.id);
    expect(submitted).toMatchObject({ status: "SUBMITTED", unitId: officeId, categoryName: "Oprogramowanie" });
    expect(submitted.events.map((event) => [event.type, event.actorName])).toEqual([
      ["CREATED", "Monorise"],
      ["SUBMITTED", "Ewa Zielińska"],
    ]);
    expect(await list(ewaToken, "scope=all&toComplete=true")).toEqual([]);
    expect(await findByNumber(annaToken, "FV/12/2026/001")).toMatchObject({ status: "SUBMITTED", unitId: officeId });

    await addInvoice({ number: "FV/01/2027/001", issueDate: "2026-12-24" });
    const next = await findByNumber(annaToken, "FV/01/2027/001");
    expect(next).toMatchObject({ status: "SUBMITTED", unitId: officeId, grossAmountPln: 123_000, canApprove: true });
    expect(next.events.map((event) => event.actorName)).toEqual(["Monorise", "Monorise"]);
    expect(titlesFor(anna)).toEqual(Array(3).fill("Wydatek do akceptacji: faktura za Monorise"));

    expect((await api<Expense>(annaToken, "POST", `/expenses/${next.id}/approve`)).data.status).toBe("APPROVED");
    expect((await api<Expense>(ewaToken, "POST", `/expenses/${next.id}/settle`)).data.status).toBe("SETTLED");
    expect(await queued()).toEqual([]);
  });

  it("odrzucona faktura wraca do osoby, która ją uzupełniła, i po zmianie jednostki trafia do akceptacji", async () => {
    await addInvoice({ number: "FV/11/2026/001" });
    const draft = await findByNumber(ewaToken, "FV/11/2026/001");
    await complete(draft.id);
    const reason = { reason: "To koszt magazynu" };
    expect((await api(annaToken, "POST", `/expenses/${draft.id}/reject`, reason)).status).toBe(200);
    expect(titlesFor(ewa)).toEqual(["Faktura za Monorise odrzucona"]);
    expect(mails.at(-1)!.body).toContain("Powód: „To koszt magazynu”");

    expect(await complete(draft.id, warehouseId)).toMatchObject({ status: "SUBMITTED", unitId: warehouseId });
    // Anna kieruje tylko Biurem, więc faktury Magazynu już nie widzi, a następna też idzie do Magazynu
    expect(await list(annaToken)).toEqual([]);
    await addInvoice({ number: "FV/12/2026/001" });
    expect(await findByNumber(ewaToken, "FV/12/2026/001")).toMatchObject({ unitId: warehouseId, status: "SUBMITTED" });

    // Po zamknięciu Magazynu nie ma czego podpowiedzieć i Ewa dostaje e-mail, że faktura czeka
    acme.archiveUnit(warehouseId);
    invalidateDirectoryCache();
    await addInvoice({ number: "FV/01/2027/001" });
    const waiting = await findByNumber(ewaToken, "FV/01/2027/001");
    expect(waiting).toMatchObject({ status: "DRAFT", unitId: null, categoryName: "Oprogramowanie" });
    expect(titlesFor(ewa).at(-1)).toBe("Faktura za Monorise do uzupełnienia");
  });

  it("korekta ma ujemną kwotę, jednostkę poprawianej faktury i odnośniki w obie strony", async () => {
    const invoice = await addInvoice({ number: "FV/12/2026/001", issueDate: "2026-12-01" });
    await complete((await findByNumber(ewaToken, "FV/12/2026/001")).id);
    const correction = await addInvoice({
      number: "KOR/12/2026/001",
      issueDate: "2026-12-10",
      corrects: [invoice],
      correctionReason: "Mniej kont",
      vatLines: [{ vatRate: "23", netMinor: -20_000, vatMinor: -4_600 }],
    });

    const corrected = await findByNumber(annaToken, "KOR/12/2026/001");
    expect(corrected).toMatchObject({
      status: "SUBMITTED",
      correction: true,
      unitId: officeId,
      ksefNumber: correction.ksefNumber,
      grossAmount: -24_600,
      grossAmountPln: -24_600,
      description: "Korekta faktury FV/12/2026/001. Powód: Mniej kont",
      corrects: [{ documentNumber: "FV/12/2026/001" }],
      corrections: [],
    });
    const original = await findByNumber(annaToken, "FV/12/2026/001");
    expect(original.corrections).toMatchObject([{ id: corrected.id, grossAmount: -24_600 }]);

    for (const id of [original.id, corrected.id]) {
      expect((await api(annaToken, "POST", `/expenses/${id}/approve`)).status).toBe(200);
    }
    const sum = await withOrganizationSystem(getDb(), acme.id, (tx) =>
      tx.expenseLine.aggregate({ _sum: { grossAmountPln: true }, where: { expense: { status: "APPROVED" } } }),
    );
    expect(Number(sum._sum.grossAmountPln)).toBe(123_000 - 24_600);
  });

  it("ten sam numer KSeF jest w firmie raz, a bez numeru KSeF pokazuje „Możliwy duplikat”", async () => {
    await api(ewaToken, "GET", "/expense-categories");
    const software = await categoryId("Oprogramowanie");
    const manual = {
      unitId: officeId,
      categoryId: software,
      merchantName: "Monorise",
      merchantTaxId: "111 111 11 11",
      documentDate: "2026-12-01",
      lines: [{ netAmount: 100_000, vatRate: "23" }],
    };
    const submitManual = async (input: Record<string, unknown>) => {
      const created = await api<Expense>(janToken, "POST", "/expenses", { ...manual, ...input });
      if (created.status !== 201) return created;
      return api<Expense>(janToken, "POST", `/expenses/${created.data.id}/submit`);
    };

    // Jan dodał już fakturę ręcznie z numerem KSeF: Monorise nie dodaje drugiej
    const known = fakeCore.addInvoice(acme.id, { number: "FV/10/2026/001" });
    const spaced = ` ${known.ksefNumber.toLowerCase()} `;
    expect((await submitManual({ documentNumber: "FV/10/2026/001", ksefNumber: spaced })).status).toBe(200);
    await receiveInvoices();
    expect(await list(ewaToken)).toMatchObject([{ source: "PERSON", ksefNumber: known.ksefNumber }]);
    expect([files.size, (await queued()).length]).toEqual([0, 0]);

    // Odwrotnie: faktura od Monorise już jest, więc ręczna z tym samym numerem KSeF nie przejdzie
    const invoice = await addInvoice({ number: "FV/11/2026/001" });
    const refused = await submitManual({ documentNumber: "FV/11/2026/001", ksefNumber: invoice.ksefNumber });
    expect([refused.status, refused.error?.message]).toEqual([409, "W firmie jest już wydatek z tym numerem KSeF"]);

    // Bez numeru KSeF zostaje ostrzeżenie; Jan nie widzi faktury od Monorise, więc nie dostaje do niej odnośnika
    const similar = await submitManual({ documentNumber: "fv/11/2026/001" });
    expect(similar.data).toMatchObject({ possibleDuplicate: true, duplicates: [] });
    const seen = await findByNumber(ewaToken, "fv/11/2026/001");
    expect(seen.duplicates).toMatchObject([{ source: "MONORISE", documentNumber: "FV/11/2026/001" }]);
  });

  it("wyłącznik w Ustawieniach zatrzymuje następne faktury i zostawia te, które już są", async () => {
    expect((await api<CompanySettings>(ewaToken, "GET", "/settings")).data).toEqual({ monoriseInvoices: true });
    expect((await api(annaToken, "GET", "/settings")).status).toBe(403);
    expect((await api(annaToken, "PATCH", "/settings", { monoriseInvoices: false })).status).toBe(403);

    await addInvoice({ number: "FV/11/2026/001" });
    expect((await setSwitch(false)).data).toEqual({ monoriseInvoices: false });
    await addInvoice({ number: "FV/12/2026/001" });
    expect((await list(ewaToken)).map((item) => item.documentNumber)).toEqual(["FV/11/2026/001"]);

    // Po włączeniu wchodzą nowe faktury, ale pominięta nie wraca
    expect((await setSwitch(true)).data).toEqual({ monoriseInvoices: true });
    await addInvoice({ number: "FV/01/2027/001" });
    expect((await list(ewaToken)).map((item) => item.documentNumber).sort()).toEqual([
      "FV/01/2027/001",
      "FV/11/2026/001",
    ]);
  });

  it("nową jednostkę da się wybrać od razu po dodaniu w Portalu", async () => {
    await addInvoice({ number: "FV/12/2026/001" });
    const draft = await findByNumber(ewaToken, "FV/12/2026/001");
    const unit = acme.addUnit({ name: "Sklep", type: "BRANCH" });
    const event = organizationUnitCreated.create({
      source: "core",
      organizationId: acme.id,
      resourceType: "unit",
      resourceId: unit.id,
      resourceVersion: 1,
      data: { name: "Sklep", type: "BRANCH", parentId: null, status: "ACTIVE" },
    });
    await createCoreEventConsumer(getDb()).handle(event);
    expect(await complete(draft.id, unit.id)).toMatchObject({ status: "SUBMITTED", unitId: unit.id });
  });

  it("wchodzi po przekroczeniu limitu miejsca, a po awarii Core wraca do kolejki", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeCore.setStorageLimit(acme.id, 1_000);
    fakeCore.setProductUsage(acme.id, "kivotasks", 5_000);
    fakeCore.failNext("getProductInvoice", { status: 503 });
    const invoice = await addInvoice({ number: "FV/11/2026/001" });
    expect(await list(ewaToken)).toEqual([]);
    expect(await queued()).toMatchObject([{ invoiceId: invoice.id, attempts: 1 }]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("wróci do kolejki"));

    // Przed terminem następnej próby nic się nie dzieje, a potem faktura wchodzi mimo pełnego limitu
    await runMonoriseInvoiceImports();
    expect(await list(ewaToken)).toEqual([]);
    // Sekunda wstecz, bo kolumna zaokrągla czas do milisekund i samo now() mogłoby wypaść w przyszłości
    await getDb().$executeRaw`
      UPDATE "public"."monorise_invoice_imports" SET "next_attempt_at" = now() - interval '1 second'
      WHERE "invoice_id" = ${invoice.id}::uuid`;
    await runMonoriseInvoiceImports();
    expect((await list(ewaToken)).map((item) => item.documentNumber)).toEqual(["FV/11/2026/001"]);
    expect([files.size, (await queued()).length]).toEqual([1, 0]);
  });

  it("kończy próby po 30 dniach i od razu, gdy Core nie zna faktury", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const old = uuidv7();
    const unknown = uuidv7();
    await getDb().$executeRaw`
      INSERT INTO "public"."monorise_invoice_imports"
        ("invoice_id", "organization_id", "created_at", "next_attempt_at")
      SELECT "id", ${acme.id}::uuid, "created_at", now() - interval '1 second'
      FROM (VALUES
        (${old}::uuid, now() - make_interval(days => ${INVOICE_IMPORT_MAX_AGE_DAYS + 1}::int)),
        (${unknown}::uuid, now())
      ) AS "rows" ("id", "created_at")`;
    fakeCore.failNext("getProductInvoice", { status: 503 });
    await runMonoriseInvoiceImports();
    expect(await queued()).toEqual([]);
    expect(await list(ewaToken)).toEqual([]);
  });

  it("w jednoosobowej firmie właścicielka sama uzupełnia i akceptuje fakturę", async () => {
    const solo = fakeCore.organization({ name: "Solo", domain: "solo.test" });
    solo.grantEntitlement("fynrafinance");
    const unitId = solo.addUnit({ name: "Firma", type: "BRANCH" }).id;
    const owner = solo.addEmployee({
      firstName: "Ola",
      lastName: "Lis",
      unitIds: [unitId],
      products: ["fynrafinance"],
    });
    const roleId = solo.addRole({ name: "Owner", product: "fynrafinance", permissions: Object.values(KEYS) }).id;
    solo.assignRole({ accountId: owner.accountId, roleId, scope: { type: "ORGANIZATION" } });
    const token = await solo.signUserToken(owner.accountId, { audience: API });

    fakeCore.addInvoice(solo.id, { number: "FV/12/2026/007" });
    await receiveInvoices();
    const draft = await findByNumber(token, "FV/12/2026/007");
    const { data: categories } = await api<{ id: string }[]>(token, "GET", "/expense-categories");
    await api(token, "PATCH", `/expenses/${draft.id}`, { unitId, categoryId: categories[0]!.id });
    expect((await api(token, "POST", `/expenses/${draft.id}/submit`)).status).toBe(200);
    const approved = await api<Expense>(token, "POST", `/expenses/${draft.id}/approve`);
    expect([approved.status, approved.data.status]).toEqual([200, "APPROVED"]);
    // Firma Acme nie dostała cudzej faktury
    expect(await list(ewaToken)).toEqual([]);
  });

  it("opisuje korektę kilku faktur i pomija puste dane", () => {
    const empty = { corrects: [], correctionReason: null, periodFrom: null, periodTo: null };
    expect(describeInvoice({ ...empty, kind: "INVOICE" })).toBeNull();
    const corrects = ["FV/1", "FV/2"].map((number) => ({ number, ksefNumber: null, invoiceId: null }));
    expect(describeInvoice({ ...empty, kind: "CORRECTION", corrects })).toBe("Korekta faktur FV/1, FV/2");
  });
});
