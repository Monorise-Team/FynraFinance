/**
 * Testy jednostkowe eksportu danych firmy (K-26, ADR-0120) niewymagające PostgreSQL:
 * dokładna zamiana kwot z groszy, ścieżki w archiwum, interwał pętli, zdarzenie
 * `organization.data_export.requested`, lista modeli Prisma oraz `collectCompanyData` na atrapach.
 */
import { organizationDataExportRequested, uuidv7 } from "@monorise-team/events";
import { CoreApiError } from "@monorise-team/sdk";
import type { ExportFile, ExportWriter } from "@monorise-team/sdk/exports";
import { Prisma, type PrismaClient } from "@fynrafinance/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailure } from "@/server/api";
import { config, DEFAULT_DATA_EXPORTS_INTERVAL_MS } from "@/server/config";
import { minorToMajor } from "@/server/csv";
import { allocateArchivePath, safePathSegment } from "@/server/data-export-tables";
import * as dataExports from "@/server/data-exports";
import { collectCompanyData, EXPORTED_MODELS, NOT_EXPORTED_MODELS, type CollectOptions } from "@/server/data-exports";
import { createCoreEventConsumer, type EventFeedDb, type EventFeedTx } from "@/server/event-feed";

const originalEnv = { ...process.env };

beforeEach(() => {
  process.env = { ...originalEnv };
});

afterEach(() => {
  process.env = { ...originalEnv };
  vi.restoreAllMocks();
});

function bytesStream(content: string): ReadableStream<Uint8Array> {
  const data = new TextEncoder().encode(content);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
}

describe("minorToMajor", () => {
  it("zamienia grosze na jednostki główne bez błędów zmiennoprzecinkowych", () => {
    const cases: [number | bigint | null | undefined, number | null, string | null][] = [
      [0n, 0, "0"],
      [5n, 0.05, "0.05"],
      [-5n, -0.05, "-0.05"],
      [113n, 1.13, "1.13"],
      [1234n, 12.34, "12.34"],
      [1999n, 19.99, "19.99"],
      [10050n, 100.5, "100.5"],
      [99_999_999_999_999n, 999_999_999_999.99, "999999999999.99"],
      [123456, 1234.56, "1234.56"],
      [null, null, null],
      [undefined, null, null],
    ];
    for (const [input, expected, expectedText] of cases) {
      const actual = minorToMajor(input);
      expect(actual).toBe(expected);
      expect(actual === null ? null : String(actual)).toBe(expectedText);
    }
    expect(String(minorToMajor(1234n))).not.toBe("12.340000000000002");
    expect(String(minorToMajor(1999n))).not.toBe("19.990000000000002");
  });
});

describe("ścieżki plików w archiwum", () => {
  it("oczyszcza znaki niedozwolone, nazwy zastrzeżone i zachowuje rozszerzenie przy skracaniu", () => {
    expect(safePathSegment("FV/12/2026", "fallback")).toBe("FV-12-2026");
    expect(safePathSegment("..", "fallback")).toBe("fallback");
    expect(safePathSegment("   ", "fallback")).toBe("fallback");
    expect(safePathSegment("CON.pdf", "fallback", true)).toBe("_CON.pdf");
    const longName = `${"a".repeat(120)}.pdf`;
    const shortened = safePathSegment(longName, "fallback", true);
    expect(shortened.length).toBeLessThanOrEqual(80);
    expect(shortened.endsWith(".pdf")).toBe(true);
  });

  it("rozwiązuje kolizje nazw bez względu na wielkość liter skróconym identyfikatorem", () => {
    const used = new Set<string>();
    const firstId = "01900000-0000-7000-8000-000000000001";
    const secondId = "01900000-0000-7000-8000-000000000002";
    const thirdId = "01900000-0000-7000-8000-000000000003";
    expect(allocateArchivePath(used, "dokumenty/wydatki/FV-1", "faktura.pdf", firstId)).toBe(
      "dokumenty/wydatki/FV-1/faktura.pdf",
    );
    expect(allocateArchivePath(used, "dokumenty/wydatki/FV-1", "FAKTURA.pdf", secondId)).toBe(
      "dokumenty/wydatki/FV-1/FAKTURA-01900000.pdf",
    );
    expect(allocateArchivePath(used, "dokumenty/wydatki/FV-1", "faktura.pdf", thirdId)).toBe(
      "dokumenty/wydatki/FV-1/faktura-01900000-2.pdf",
    );
  });
});

describe("konfiguracja eksportu danych firmy", () => {
  it("ustawia domyślny interwał 5 minut i zamienia błędne wartości na 0", () => {
    delete process.env.FYNRAFINANCE_DATA_EXPORTS_INTERVAL_MS;
    expect(config.dataExportsIntervalMs).toBe(DEFAULT_DATA_EXPORTS_INTERVAL_MS);
    expect(DEFAULT_DATA_EXPORTS_INTERVAL_MS).toBe(300_000);

    process.env.FYNRAFINANCE_DATA_EXPORTS_INTERVAL_MS = "0";
    expect(config.dataExportsIntervalMs).toBe(0);

    process.env.FYNRAFINANCE_DATA_EXPORTS_INTERVAL_MS = "60000";
    expect(config.dataExportsIntervalMs).toBe(60_000);

    for (const invalid of ["abc", "-1", "10.5", "Infinity"]) {
      process.env.FYNRAFINANCE_DATA_EXPORTS_INTERVAL_MS = invalid;
      expect(config.dataExportsIntervalMs).toBe(0);
    }
  });

  it("zna każdą tabelę w schemacie Prisma", () => {
    expect([...EXPORTED_MODELS, ...Object.keys(NOT_EXPORTED_MODELS)].sort()).toEqual(
      Object.keys(Prisma.ModelName).sort(),
    );
  });
});

describe("event-feed: organization.data_export.requested", () => {
  function createMockDb(txOverrides: Partial<EventFeedTx> = {}): EventFeedDb {
    const processed = new Set<string>();
    return {
      async $transaction<R>(fn: (tx: EventFeedTx) => Promise<R>): Promise<R> {
        const tx: EventFeedTx = {
          processedEvent: {
            async findUnique({ where }) {
              const key = `${where.consumer_eventId.consumer}:${where.consumer_eventId.eventId}`;
              return processed.has(key) ? { eventId: where.consumer_eventId.eventId } : null;
            },
            async create({ data }) {
              processed.add(`${data.consumer}:${data.eventId}`);
              return data;
            },
          },
          ...txOverrides,
        };
        return fn(tx);
      },
      eventFeedCursor: {
        findUnique: async () => null,
        upsert: async ({ create }) => create,
      },
    };
  }

  it("tylko budzi pętlę eksportu i nie wywołuje innych zapytań SQL poza sprawdzeniem usuniętej firmy", async () => {
    const sqlText = (call: unknown[] | undefined) =>
      Array.isArray(call?.[0]) ? call[0].join("") : String(call?.[0] ?? "");
    const wakeSpy = vi.spyOn(dataExports, "wakeDataExports").mockImplementation(() => {});
    const executeRaw = vi.fn().mockResolvedValue(0);
    const queryRaw = vi.fn().mockResolvedValue([]);
    const consumer = createCoreEventConsumer(
      createMockDb({
        $executeRaw: executeRaw as EventFeedTx["$executeRaw"],
        $queryRaw: queryRaw as EventFeedTx["$queryRaw"],
      }),
    );
    const event = organizationDataExportRequested.create({
      source: "core",
      organizationId: uuidv7(),
      resourceType: "data_export",
      resourceId: uuidv7(),
      resourceVersion: 1,
      data: { exportId: uuidv7() },
    });

    await expect(consumer.handle(event)).resolves.toBe("processed");
    expect(wakeSpy).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(sqlText(executeRaw.mock.calls[0])).toContain("pg_advisory_xact_lock_shared");
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(sqlText(queryRaw.mock.calls[0])).toContain("company_removals");
  });
});

describe("collectCompanyData na atrapach", () => {
  function makeMockDb(rowsByModel: Record<string, { id: string; [key: string]: unknown }[]>) {
    const executeRaw = vi.fn().mockResolvedValue(0);
    const makeTable = (name: string) => ({
      async findMany(args: { where?: { id?: { gt?: string } }; take: number }) {
        const gt = args.where?.id?.gt;
        return (rowsByModel[name] ?? [])
          .filter((row) => (gt === undefined ? true : row.id > gt))
          .sort((a, b) => a.id.localeCompare(b.id))
          .slice(0, args.take);
      },
    });
    const tx = {
      $executeRaw: executeRaw,
      expenseCategory: makeTable("expenseCategory"),
      expense: makeTable("expense"),
      expenseLine: makeTable("expenseLine"),
      expenseEvent: makeTable("expenseEvent"),
      expenseDocument: makeTable("expenseDocument"),
      incomeCategory: makeTable("incomeCategory"),
      income: makeTable("income"),
      incomeLine: makeTable("incomeLine"),
      incomeDocument: makeTable("incomeDocument"),
      budget: makeTable("budget"),
      budgetAlert: makeTable("budgetAlert"),
      kivotasksProject: makeTable("kivotasksProject"),
      laborCostMonth: makeTable("laborCostMonth"),
      organizationSettings: makeTable("organizationSettings"),
    };
    const db = {
      $transaction: async <R>(fn: (client: typeof tx) => Promise<R>) => fn(tx),
    } as unknown as PrismaClient;
    return { db, executeRaw };
  }

  async function runCollect(options: CollectOptions, organizationId: string) {
    const tables = new Map<string, Record<string, unknown>[]>();
    const files: ExportFile[] = [];
    const folders = new Map<string, string>();
    const writer: ExportWriter = {
      addTable: async ({ name, columns, rows }) => {
        const list: Record<string, unknown>[] = [];
        for await (const row of rows) {
          list.push(Object.fromEntries(columns.map(({ key, value }) => [key, value(row)])));
        }
        tables.set(name, list);
      },
      addFile: async (file) => {
        files.push(file);
      },
      describeFolder: (folder, description) => {
        folders.set(folder, description);
      },
    };
    await collectCompanyData(
      writer,
      { organizationId, organizationName: "Acme", exportId: uuidv7(), attempt: 1 },
      new AbortController().signal,
      options,
    );
    return { tables, files, folders };
  }

  const orgId = "01900000-0000-7000-8000-000000000010";
  const annaAccountId = "01900000-0000-7000-8000-000000000020";
  const annaEmployeeId = "01900000-0000-7000-8000-000000000021";
  const removedEmployeeId = "01900000-0000-7000-8000-000000000031";
  const removedOldAccountId = "01900000-0000-7000-8000-000000000030";
  const unitId = "01900000-0000-7000-8000-000000000040";
  const now = new Date("2026-12-01T10:00:00.000Z");

  function sampleFixtures() {
    const expCatId = "01900000-0000-7000-8000-000000000101";
    const incCatId = "01900000-0000-7000-8000-000000000102";
    const expId1 = "01900000-0000-7000-8000-000000000201";
    const expId2 = "01900000-0000-7000-8000-000000000202";
    const expDocKey1 = `expenses/${orgId}/${expId1}/secret-key-1`;
    const expDocKey2 = `expenses/${orgId}/${expId2}/secret-key-2`;
    const incId = "01900000-0000-7000-8000-000000000301";
    const incDocKey = `incomes/${orgId}/${incId}/secret-key-3`;
    const budgetId = "01900000-0000-7000-8000-000000000401";

    return {
      secretKeys: [expDocKey1, expDocKey2, incDocKey],
      rows: {
        expenseCategory: [
          {
            id: expCatId,
            organizationId: orgId,
            name: "Podróże",
            active: true,
            position: 1,
            createdAt: now,
            updatedAt: now,
          },
        ],
        expense: [
          {
            id: expId1,
            organizationId: orgId,
            accountId: annaAccountId,
            employeeId: annaEmployeeId,
            unitId,
            categoryId: expCatId,
            category: { name: "Podróże" },
            merchantName: "Hotel Gdańsk",
            merchantTaxId: "PL5830001234",
            documentNumber: "FV/10/2026",
            documentDate: new Date("2026-11-27T00:00:00.000Z"),
            description: "Nocleg",
            currency: "PLN",
            exchangeRate: null,
            exchangeRateDate: null,
            exchangeRateTable: null,
            exchangeRateSource: null,
            status: "SETTLED",
            submittedAt: now,
            decidedByAccountId: annaAccountId,
            decidedAt: now,
            rejectionReason: null,
            settledByAccountId: annaAccountId,
            settledAt: now,
            createdAt: now,
            updatedAt: now,
            lines: [
              {
                netAmount: 1000n,
                vatAmount: 234n,
                grossAmount: 1234n,
                netAmountPln: 1000n,
                vatAmountPln: 234n,
                grossAmountPln: 1234n,
              },
            ],
          },
          {
            id: expId2,
            organizationId: orgId,
            accountId: removedOldAccountId,
            employeeId: removedEmployeeId,
            unitId,
            categoryId: expCatId,
            category: { name: "Podróże" },
            merchantName: "Koleje",
            merchantTaxId: null,
            documentNumber: "BIL/2026",
            documentDate: new Date("2026-11-28T00:00:00.000Z"),
            description: "Bilet",
            currency: "EUR",
            exchangeRate: { toString: () => "4.2954" },
            exchangeRateDate: new Date("2026-11-27T00:00:00.000Z"),
            exchangeRateTable: "230/A/NBP/2026",
            exchangeRateSource: "NBP",
            status: "APPROVED",
            submittedAt: now,
            decidedByAccountId: annaAccountId,
            decidedAt: now,
            rejectionReason: null,
            settledByAccountId: null,
            settledAt: null,
            createdAt: now,
            updatedAt: now,
            lines: [
              {
                netAmount: 1999n,
                vatAmount: 0n,
                grossAmount: 1999n,
                netAmountPln: 8587n,
                vatAmountPln: 0n,
                grossAmountPln: 8587n,
              },
            ],
          },
        ],
        expenseLine: [
          {
            id: "01900000-0000-7000-8000-000000000211",
            organizationId: orgId,
            expenseId: expId1,
            expense: { documentNumber: "FV/10/2026", currency: "PLN" },
            position: 1,
            description: "Nocleg",
            netAmount: 1000n,
            vatRate: "RATE_23",
            vatAmount: 234n,
            grossAmount: 1234n,
            netAmountPln: 1000n,
            vatAmountPln: 234n,
            grossAmountPln: 1234n,
            createdAt: now,
            updatedAt: now,
          },
        ],
        expenseEvent: [
          {
            id: "01900000-0000-7000-8000-000000000221",
            organizationId: orgId,
            expenseId: expId1,
            expense: { documentNumber: "FV/10/2026" },
            actorAccountId: annaAccountId,
            type: "SETTLED",
            note: null,
            createdAt: now,
          },
        ],
        expenseDocument: [
          {
            id: "01900000-0000-7000-8000-000000000231",
            organizationId: orgId,
            expenseId: expId1,
            expense: { documentNumber: "FV/10/2026" },
            fileName: "hotel.pdf",
            contentType: "application/pdf",
            sizeBytes: 9,
            sha256: "a".repeat(64),
            storageKey: expDocKey1,
            uploadedByAccountId: annaAccountId,
            createdAt: now,
          },
          {
            id: "01900000-0000-7000-8000-000000000232",
            organizationId: orgId,
            expenseId: expId2,
            expense: { documentNumber: "BIL/2026" },
            fileName: "bilet.pdf",
            contentType: "application/pdf",
            sizeBytes: 9,
            sha256: "b".repeat(64),
            storageKey: expDocKey2,
            uploadedByAccountId: removedOldAccountId,
            createdAt: now,
          },
        ],
        incomeCategory: [
          {
            id: incCatId,
            organizationId: orgId,
            name: "Usługi",
            active: true,
            position: 1,
            createdAt: now,
            updatedAt: now,
          },
        ],
        income: [
          {
            id: incId,
            organizationId: orgId,
            unitId,
            categoryId: incCatId,
            category: { name: "Usługi" },
            customerName: "Klient Sp. z o.o.",
            customerTaxId: "PL1234567890",
            documentNumber: "FS/1/2026",
            documentDate: new Date("2026-11-20T00:00:00.000Z"),
            description: "Doradztwo",
            currency: "PLN",
            exchangeRate: null,
            exchangeRateDate: null,
            exchangeRateTable: null,
            exchangeRateSource: null,
            createdByAccountId: annaAccountId,
            updatedByAccountId: annaAccountId,
            createdAt: now,
            updatedAt: now,
            lines: [
              {
                netAmount: 100_000n,
                vatAmount: 23_000n,
                grossAmount: 123_000n,
                netAmountPln: 100_000n,
                vatAmountPln: 23_000n,
                grossAmountPln: 123_000n,
              },
            ],
          },
        ],
        incomeLine: [
          {
            id: "01900000-0000-7000-8000-000000000311",
            organizationId: orgId,
            incomeId: incId,
            income: { documentNumber: "FS/1/2026", currency: "PLN" },
            position: 1,
            description: "Doradztwo",
            netAmount: 100_000n,
            vatRate: "RATE_23",
            vatAmount: 23_000n,
            grossAmount: 123_000n,
            netAmountPln: 100_000n,
            vatAmountPln: 23_000n,
            grossAmountPln: 123_000n,
            createdAt: now,
            updatedAt: now,
          },
        ],
        incomeDocument: [
          {
            id: "01900000-0000-7000-8000-000000000321",
            organizationId: orgId,
            incomeId: incId,
            income: { documentNumber: "FS/1/2026" },
            fileName: "faktura.pdf",
            contentType: "application/pdf",
            sizeBytes: 9,
            sha256: "c".repeat(64),
            storageKey: incDocKey,
            uploadedByAccountId: annaAccountId,
            createdAt: now,
          },
        ],
        budget: [
          {
            id: budgetId,
            organizationId: orgId,
            unitId,
            categoryId: expCatId,
            category: { name: "Podróże" },
            period: "QUARTER",
            periodStart: new Date("2026-10-01T00:00:00.000Z"),
            amount: 500_000n,
            note: "Q4",
            createdByAccountId: annaAccountId,
            updatedByAccountId: annaAccountId,
            createdAt: now,
            updatedAt: now,
          },
        ],
        budgetAlert: [
          {
            id: "01900000-0000-7000-8000-000000000411",
            organizationId: orgId,
            budgetId,
            budget: {
              unitId,
              period: "QUARTER",
              periodStart: new Date("2026-10-01T00:00:00.000Z"),
              categoryId: expCatId,
              category: { name: "Podróże" },
            },
            threshold: 80,
            spentAmount: 410_000n,
            budgetAmount: 500_000n,
            createdAt: now,
            clearedAt: null,
          },
        ],
      },
    };
  }

  function fakeDirectoryCore() {
    return {
      listProductDirectoryEmployees: async () => ({
        items: [
          {
            id: annaEmployeeId,
            accountId: annaAccountId,
            firstName: "Anna",
            lastName: "Nowak",
            status: "ACTIVE",
            workEmail: "anna@acme.test",
            jobTitle: null,
          },
          {
            id: removedEmployeeId,
            accountId: null,
            firstName: "Usunięta osoba",
            lastName: "#1",
            status: "ANONYMIZED",
            workEmail: null,
            jobTitle: null,
          },
        ],
        nextCursor: null,
      }),
    } as unknown as CollectOptions["core"];
  }

  it("oddaje wszystkie tabele, dokładne kwoty, zamaskowane nazwisko, pliki i ukrywa storageKey", async () => {
    const fixture = sampleFixtures();
    const { db, executeRaw } = makeMockDb(fixture.rows);
    const { tables, files, folders } = await runCollect(
      {
        db,
        core: fakeDirectoryCore(),
        pageSize: 1,
        storage: {
          getObject: async (key) => ({ body: bytesStream(`content:${key}`), contentLength: 20 }),
        },
      },
      orgId,
    );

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
    expect(executeRaw).toHaveBeenCalled();

    expect(tables.get("wydatki")).toMatchObject([
      {
        documentNumber: "FV/10/2026",
        documentDate: "2026-11-27",
        status: "Rozliczony",
        person: "Anna Nowak",
        personEmployeeId: annaEmployeeId,
        grossAmount: 12.34,
        netAmount: 10,
        vatAmount: 2.34,
      },
      {
        documentNumber: "BIL/2026",
        status: "Zaakceptowany",
        person: "Usunięta osoba #1",
        personEmployeeId: removedEmployeeId,
        currency: "EUR",
        grossAmount: 19.99,
        exchangeRate: 4.2954,
        exchangeRateSource: "Kurs NBP",
        grossAmountPln: 85.87,
      },
    ]);
    expect(tables.get("pozycje-wydatkow")).toMatchObject([{ vatRate: "23%", grossAmount: 12.34 }]);
    expect(tables.get("historia-wydatkow")).toMatchObject([{ type: "Rozliczenie", actor: "Anna Nowak" }]);
    expect(tables.get("budzety")).toMatchObject([{ period: "Kwartał", periodStart: "2026-10-01", amount: 5000 }]);
    expect(tables.get("ostrzezenia-budzetow")).toMatchObject([
      { threshold: 80, spentAmount: 4100, budgetAmount: 5000 },
    ]);

    expect([...folders.keys()]).toEqual(["dokumenty/wydatki", "dokumenty/przychody"]);
    expect(files.map((file) => file.path)).toEqual([
      "dokumenty/wydatki/FV-10-2026/hotel.pdf",
      "dokumenty/wydatki/BIL-2026/bilet.pdf",
      "dokumenty/przychody/FS-1-2026/faktura.pdf",
    ]);
    expect(tables.get("dokumenty-wydatkow")).toMatchObject([
      { archivePath: "dokumenty/wydatki/FV-10-2026/hotel.pdf", fileIncluded: true },
      { archivePath: "dokumenty/wydatki/BIL-2026/bilet.pdf", fileIncluded: true },
    ]);

    const serialized = JSON.stringify([...tables.values()]);
    for (const secretKey of fixture.secretKeys) {
      expect(serialized).not.toContain(secretKey);
    }
    expect(serialized).not.toContain("storageKey");
  });

  it("zostawia wiersz z fileIncluded=false przy 404 z magazynu, a przy 503 przerywa próbę", async () => {
    const fixture = sampleFixtures();
    const { db } = makeMockDb(fixture.rows);
    const missingResult = await runCollect(
      {
        db,
        core: fakeDirectoryCore(),
        storage: {
          getObject: async (key) => {
            if (key === fixture.secretKeys[1]) {
              throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono dokumentu");
            }
            return { body: bytesStream("ok"), contentLength: 2 };
          },
        },
      },
      orgId,
    );
    expect(missingResult.tables.get("dokumenty-wydatkow")).toMatchObject([
      { archivePath: "dokumenty/wydatki/FV-10-2026/hotel.pdf", fileIncluded: true },
      { archivePath: null, fileIncluded: false },
    ]);
    expect(missingResult.files.map((file) => file.path)).toEqual([
      "dokumenty/wydatki/FV-10-2026/hotel.pdf",
      "dokumenty/przychody/FS-1-2026/faktura.pdf",
    ]);

    await expect(
      runCollect(
        {
          db,
          core: fakeDirectoryCore(),
          storage: {
            getObject: async () => {
              throw new ApiFailure(503, "INTERNAL_ERROR", "Magazyn niedostępny");
            },
          },
        },
        orgId,
      ),
    ).rejects.toThrow("Magazyn niedostępny");
  });

  it("po 403/404 z katalogu Core oddaje puste nazwiska, a przy 503 przerywa próbę", async () => {
    const fixture = sampleFixtures();
    const { db } = makeMockDb(fixture.rows);
    const failingCore = (status: number) => ({
      listProductDirectoryEmployees: () =>
        Promise.reject(new CoreApiError({ status, code: "X", message: "Odmowa", details: [], requestId: "r" })),
    });
    const storage = { getObject: async () => ({ body: bytesStream("ok"), contentLength: 2 }) };

    for (const status of [403, 404]) {
      const result = await runCollect({ db, core: failingCore(status), storage }, orgId);
      expect(result.tables.get("wydatki")).toMatchObject([
        { person: undefined, personEmployeeId: annaEmployeeId },
        { person: undefined, personEmployeeId: removedEmployeeId },
      ]);
    }

    await expect(runCollect({ db, core: failingCore(503), storage }, orgId)).rejects.toThrow("Odmowa");
  });
});
