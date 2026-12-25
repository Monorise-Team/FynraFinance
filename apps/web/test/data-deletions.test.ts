/**
 * Testy jednostkowe usuwania danych firmy (K-26, ADR-0120) niewymagające PostgreSQL:
 * usuwanie obiektów po prefiksie w S3, wspólne pomocniki prefiksów, interwał pętli,
 * zdarzenie `organization.data_deletion.requested`, lista modeli Prisma oraz wieloprzebiegowe `deleteCompanyData`.
 */
import { DeleteObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { organizationDataDeletionRequested, uuidv7 } from "@monorise-team/events";
import { Prisma, type PrismaClient } from "@fynrafinance/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailure } from "@/server/api";
import { config, DEFAULT_DATA_DELETIONS_INTERVAL_MS } from "@/server/config";
import * as dataDeletions from "@/server/data-deletions";
import { deleteCompanyData, DELETED_MODELS, KEPT_MODELS } from "@/server/data-deletions";
import {
  buildExpenseDocumentStorageKey,
  buildIncomeDocumentStorageKey,
  companyDocumentStoragePrefixes,
  expenseDocumentsPrefix,
  incomeDocumentsPrefix,
} from "@/server/document-helpers";
import { createCoreEventConsumer, type EventFeedDb, type EventFeedTx } from "@/server/event-feed";
import { deleteObjectsByPrefix, resetFileStorageClient, setFileStorageForTests } from "@/server/file-storage";

const originalEnv = { ...process.env };

beforeEach(() => {
  process.env = { ...originalEnv };
  setFileStorageForTests(null);
  resetFileStorageClient();
});

afterEach(() => {
  process.env = { ...originalEnv };
  setFileStorageForTests(null);
  resetFileStorageClient();
  vi.restoreAllMocks();
});

describe("deleteObjectsByPrefix", () => {
  it("usuwa dwie strony z ListObjectsV2, najwyżej 10 obiektów naraz", async () => {
    vi.stubEnv("FYNRAFINANCE_S3_BUCKET", "test-bucket");
    const orgId = uuidv7();
    const prefix = expenseDocumentsPrefix(orgId);
    const page1Keys = Array.from({ length: 12 }, (_, index) => `${prefix}exp-1/doc-${index}`);
    const page2Keys = Array.from({ length: 3 }, (_, index) => `${prefix}exp-2/doc-${index}`);
    const deleted: string[] = [];
    const tokensSeen: (string | undefined)[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    vi.spyOn(S3Client.prototype, "send").mockImplementation(async (command: unknown) => {
      if (command instanceof ListObjectsV2Command) {
        expect(command.input.Bucket).toBe("test-bucket");
        expect(command.input.Prefix).toBe(prefix);
        tokensSeen.push(command.input.ContinuationToken);
        if (!command.input.ContinuationToken) {
          return {
            Contents: page1Keys.map((Key) => ({ Key })),
            IsTruncated: true,
            NextContinuationToken: "page-2",
          };
        }
        return {
          Contents: page2Keys.map((Key) => ({ Key })),
          IsTruncated: false,
        };
      }
      if (command instanceof DeleteObjectCommand) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        const key = command.input.Key!;
        inFlight -= 1;
        deleted.push(key);
        return {};
      }
      throw new Error("Unexpected S3 command");
    });

    await expect(deleteObjectsByPrefix(prefix)).resolves.toBeUndefined();
    expect(tokensSeen).toEqual([undefined, "page-2"]);
    expect(deleted.sort()).toEqual([...page1Keys, ...page2Keys].sort());
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(10);
  });

  it.each([
    ["AccessDenied", 403],
    ["NoSuchBucket", 404],
  ])("mapuje błąd %s na 503 i nie zapisuje klucza ani prefiksu w logu", async (name, httpStatusCode) => {
    vi.stubEnv("FYNRAFINANCE_S3_BUCKET", "test-bucket");
    const orgId = uuidv7();
    const prefix = incomeDocumentsPrefix(orgId);
    const key = `${prefix}inc-1/secret-doc`;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    vi.spyOn(S3Client.prototype, "send").mockImplementation(async (command: unknown) => {
      if (command instanceof ListObjectsV2Command) {
        return { Contents: [{ Key: key }], IsTruncated: false };
      }
      if (command instanceof DeleteObjectCommand) {
        throw Object.assign(new Error(`${name} for ${key}`), { name, $metadata: { httpStatusCode } });
      }
      throw new Error("Unexpected S3 command");
    });

    await expect(deleteObjectsByPrefix(prefix)).rejects.toMatchObject({ status: 503, code: "INTERNAL_ERROR" });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = warnSpy.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain(key);
    expect(logged).not.toContain(prefix);
  });

  it("odrzuca pusty prefiks, sam ukośnik i prefiks bez ukośnika na końcu bez wywołania S3", async () => {
    const sendSpy = vi.spyOn(S3Client.prototype, "send");
    for (const invalid of ["", "/", "expenses/org-1"]) {
      await expect(deleteObjectsByPrefix(invalid)).rejects.toThrow(/ukośnikiem/);
    }
    expect(sendSpy).not.toHaveBeenCalled();
  });
});

describe("prefiksy kluczy dokumentów", () => {
  it("buduje klucze wydatków i przychodów ze wspólnych prefiksów firmy", () => {
    const organizationId = uuidv7();
    const expenseId = uuidv7();
    const incomeId = uuidv7();
    const documentId = uuidv7();
    expect(companyDocumentStoragePrefixes(organizationId)).toEqual([
      `expenses/${organizationId}/`,
      `incomes/${organizationId}/`,
    ]);
    expect(buildExpenseDocumentStorageKey({ organizationId, expenseId, documentId })).toBe(
      `${expenseDocumentsPrefix(organizationId)}${expenseId}/${documentId}`,
    );
    expect(buildIncomeDocumentStorageKey({ organizationId, incomeId, documentId })).toBe(
      `${incomeDocumentsPrefix(organizationId)}${incomeId}/${documentId}`,
    );
  });
});

describe("konfiguracja i lista modeli usuwania danych firmy", () => {
  it("ustawia domyślny interwał 5 minut i zamienia błędne wartości na 0", () => {
    delete process.env.FYNRAFINANCE_DATA_DELETIONS_INTERVAL_MS;
    expect(config.dataDeletionsIntervalMs).toBe(DEFAULT_DATA_DELETIONS_INTERVAL_MS);
    expect(DEFAULT_DATA_DELETIONS_INTERVAL_MS).toBe(300_000);

    process.env.FYNRAFINANCE_DATA_DELETIONS_INTERVAL_MS = "0";
    expect(config.dataDeletionsIntervalMs).toBe(0);

    process.env.FYNRAFINANCE_DATA_DELETIONS_INTERVAL_MS = "60000";
    expect(config.dataDeletionsIntervalMs).toBe(60_000);

    for (const invalid of ["abc", "-1", "10.5", "Infinity"]) {
      process.env.FYNRAFINANCE_DATA_DELETIONS_INTERVAL_MS = invalid;
      expect(config.dataDeletionsIntervalMs).toBe(0);
    }
  });

  it("zna każdą tabelę w schemacie Prisma", () => {
    expect([...DELETED_MODELS, ...Object.keys(KEPT_MODELS)].sort()).toEqual(Object.keys(Prisma.ModelName).sort());
  });
});

describe("event-feed: organization.data_deletion.requested", () => {
  it("tylko budzi pętlę usuwania i nie wykonuje innych zapytań SQL poza sprawdzeniem usuniętej firmy", async () => {
    const sqlText = (call: unknown[] | undefined) =>
      Array.isArray(call?.[0]) ? call[0].join("") : String(call?.[0] ?? "");
    const wakeSpy = vi.spyOn(dataDeletions, "wakeDataDeletions").mockImplementation(() => {});
    const executeRaw = vi.fn().mockResolvedValue(0);
    const queryRaw = vi.fn().mockResolvedValue([]);
    const db: EventFeedDb = {
      async $transaction<R>(fn: (tx: EventFeedTx) => Promise<R>): Promise<R> {
        const tx: EventFeedTx = {
          $executeRaw: executeRaw as EventFeedTx["$executeRaw"],
          $queryRaw: queryRaw as EventFeedTx["$queryRaw"],
          processedEvent: { findUnique: async () => null, create: async ({ data }) => data },
        };
        return fn(tx);
      },
      eventFeedCursor: { findUnique: async () => null, upsert: async ({ create }) => create },
    };
    const event = organizationDataDeletionRequested.create({
      source: "core",
      organizationId: uuidv7(),
      resourceType: "data_deletion",
      resourceId: uuidv7(),
      resourceVersion: 1,
      data: { requestId: uuidv7() },
    });

    await expect(createCoreEventConsumer(db).handle(event)).resolves.toBe("processed");
    expect(wakeSpy).toHaveBeenCalledTimes(1);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(sqlText(executeRaw.mock.calls[0])).toContain("pg_advisory_xact_lock_shared");
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(sqlText(queryRaw.mock.calls[0])).toContain("company_removals");
  });
});

describe("deleteCompanyData: kolejne przebiegi", () => {
  function makeMockDb(countsForSession: number[]) {
    let call = 0;
    const makeTable = (name: string) => ({
      deleteMany: async () => {
        if (name !== "session") return { count: 0 };
        const count = countsForSession[call] ?? countsForSession.at(-1) ?? 0;
        call += 1;
        return { count };
      },
    });
    const tx = {
      $executeRaw: async () => 0,
      session: makeTable("session"),
      inboxItem: makeTable("inboxItem"),
      budgetAlert: makeTable("budgetAlert"),
      budget: makeTable("budget"),
      expenseDocument: makeTable("expenseDocument"),
      expenseEvent: makeTable("expenseEvent"),
      expenseLine: makeTable("expenseLine"),
      expense: makeTable("expense"),
      expenseCategory: makeTable("expenseCategory"),
      incomeDocument: makeTable("incomeDocument"),
      incomeLine: makeTable("incomeLine"),
      income: makeTable("income"),
      incomeCategory: makeTable("incomeCategory"),
      kivotasksProject: makeTable("kivotasksProject"),
      laborCostPart: makeTable("laborCostPart"),
      laborCostMonth: makeTable("laborCostMonth"),
      organizationSettings: makeTable("organizationSettings"),
      monoriseInvoiceImport: makeTable("monoriseInvoiceImport"),
      documentOrganization: makeTable("documentOrganization"),
      personRemovalFile: makeTable("personRemovalFile"),
      personRemoval: makeTable("personRemoval"),
    };
    const db = { $transaction: async <R>(fn: (client: typeof tx) => Promise<R>) => fn(tx) } as unknown as PrismaClient;
    return { db, sessionPasses: () => call };
  }

  function stubEmptyStorage() {
    setFileStorageForTests({
      putObject: async () => {},
      getObject: async () => {
        throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono");
      },
      deleteObject: async () => {},
      listObjects: async () => ({ keys: [] }),
    });
  }

  it("kończy po pierwszym pustym przebiegu", async () => {
    stubEmptyStorage();
    const { db, sessionPasses } = makeMockDb([1, 0]);
    await expect(deleteCompanyData(db, { organizationId: uuidv7(), requestId: uuidv7() })).resolves.toBeUndefined();
    expect(sessionPasses()).toBe(2);
  });

  it("rzuca błąd bez danych firmy po pięciu przebiegach, które wciąż usuwały wiersze", async () => {
    stubEmptyStorage();
    const organizationId = uuidv7();
    const { db, sessionPasses } = makeMockDb([1, 1, 1, 1, 1]);
    await expect(deleteCompanyData(db, { organizationId, requestId: uuidv7() })).rejects.toThrow(/pięciu przebiegach/);
    expect(sessionPasses()).toBe(5);
  });
});
