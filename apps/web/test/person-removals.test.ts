/**
 * Testy jednostkowe usuwania danych osoby (K-26, ADR-0120) niewymagające PostgreSQL:
 * konfiguracja interwału, osobny zakres Core, kolejka usuwania plików, pomijanie e-maila do usuniętej osoby
 * oraz obsługa zdarzenia `organization.employee.anonymized` w odbiorcy zdarzeń.
 */
import { organizationEmployeeAnonymized, uuidv7 } from "@monorise-team/events";
import type { PrismaClient } from "@fynrafinance/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config, DEFAULT_PERSON_REMOVALS_INTERVAL_MS } from "@/server/config";
import { CORE_DATA_REQUESTS_WRITE_SCOPE, CORE_MACHINE_SCOPES } from "@/server/core-machine";
import { createCoreEventConsumer, type EventFeedDb, type EventFeedTx } from "@/server/event-feed";
import { notifyExpenseDecided } from "@/server/expense-notifications";
import { setFileStorageForTests } from "@/server/file-storage";
import { deleteRemovedFiles } from "@/server/person-removals";
import * as storageLimit from "@/server/storage-limit";

const originalEnv = { ...process.env };

beforeEach(() => {
  process.env = { ...originalEnv };
});

afterEach(() => {
  process.env = { ...originalEnv };
  setFileStorageForTests(null);
  vi.restoreAllMocks();
});

describe("konfiguracja i zakres Core dla usuwania danych osoby", () => {
  it("ustawia domyślny interwał 15 s i zamienia błędne wartości na 0", () => {
    delete process.env.FYNRAFINANCE_PERSON_REMOVALS_INTERVAL_MS;
    expect(config.personRemovalsIntervalMs).toBe(DEFAULT_PERSON_REMOVALS_INTERVAL_MS);
    expect(DEFAULT_PERSON_REMOVALS_INTERVAL_MS).toBe(15_000);

    process.env.FYNRAFINANCE_PERSON_REMOVALS_INTERVAL_MS = "0";
    expect(config.personRemovalsIntervalMs).toBe(0);

    process.env.FYNRAFINANCE_PERSON_REMOVALS_INTERVAL_MS = "2500";
    expect(config.personRemovalsIntervalMs).toBe(2500);

    for (const invalid of ["abc", "-1", "10.5", "Infinity"]) {
      process.env.FYNRAFINANCE_PERSON_REMOVALS_INTERVAL_MS = invalid;
      expect(config.personRemovalsIntervalMs).toBe(0);
    }
  });

  it("trzyma core:data_requests.write poza domyślnym tokenem maszynowym", () => {
    expect(CORE_DATA_REQUESTS_WRITE_SCOPE).toBe("core:data_requests.write");
    expect(CORE_MACHINE_SCOPES.split(" ")).not.toContain(CORE_DATA_REQUESTS_WRITE_SCOPE);
  });
});

describe("deleteRemovedFiles", () => {
  function createQueueDb(rows: { storageKey: string; requestId: string; organizationId: string }[]) {
    const remaining = new Map(rows.map((row) => [row.storageKey, row]));
    const db = {
      personRemovalFile: {
        async findMany(args: { where?: { storageKey?: { gt?: string } }; take: number }) {
          const gt = args.where?.storageKey?.gt;
          return [...remaining.values()]
            .filter((row) => (gt === undefined ? true : row.storageKey > gt))
            .sort((a, b) => a.storageKey.localeCompare(b.storageKey))
            .slice(0, args.take);
        },
        async deleteMany(args: { where: { storageKey: string } }) {
          const existed = remaining.delete(args.where.storageKey);
          return { count: existed ? 1 : 0 };
        },
      },
    } as unknown as PrismaClient;
    return { db, remaining };
  }

  it("usuwa pliki porcjami i zgłasza zużycie raz na firmę", async () => {
    const orgA = uuidv7();
    const orgB = uuidv7();
    const requestId = uuidv7();
    const rows = Array.from({ length: 105 }, (_, index) => ({
      storageKey: `expenses/${index < 102 ? orgA : orgB}/${uuidv7()}/${String(index).padStart(3, "0")}`,
      requestId,
      organizationId: index < 102 ? orgA : orgB,
    }));
    const { db, remaining } = createQueueDb(rows);

    const deletedKeys: string[] = [];
    setFileStorageForTests({
      putObject: async () => {},
      getObject: async () => {
        throw new Error("not used");
      },
      deleteObject: async (key) => {
        deletedKeys.push(key);
      },
      listObjects: async () => ({ keys: [] }),
    });
    const reportSpy = vi.spyOn(storageLimit, "reportStorageChange").mockImplementation(() => {});

    await deleteRemovedFiles(db);

    expect(remaining.size).toBe(0);
    expect(deletedKeys).toHaveLength(105);
    expect(reportSpy).toHaveBeenCalledTimes(2);
    expect(reportSpy).toHaveBeenCalledWith(orgA);
    expect(reportSpy).toHaveBeenCalledWith(orgB);
  });

  it("nie zatrzymuje się na błędzie jednego pliku i nie loguje klucza pliku ani danych osoby", async () => {
    const orgId = uuidv7();
    const requestId = uuidv7();
    const failingKey = `expenses/${orgId}/${uuidv7()}/${uuidv7()}`;
    const okKey = `expenses/${orgId}/${uuidv7()}/${uuidv7()}`;
    const { db, remaining } = createQueueDb([
      { storageKey: failingKey, requestId, organizationId: orgId },
      { storageKey: okKey, requestId, organizationId: orgId },
    ]);

    setFileStorageForTests({
      putObject: async () => {},
      getObject: async () => {
        throw new Error("not used");
      },
      deleteObject: async (key) => {
        if (key === failingKey) {
          throw new Error(`S3 failure for ${failingKey}`);
        }
      },
      listObjects: async () => ({ keys: [] }),
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const reportSpy = vi.spyOn(storageLimit, "reportStorageChange").mockImplementation(() => {});

    await expect(deleteRemovedFiles(db)).resolves.toBeUndefined();

    expect([...remaining.keys()]).toEqual([failingKey]);
    expect(reportSpy).toHaveBeenCalledTimes(1);
    expect(reportSpy).toHaveBeenCalledWith(orgId);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = warnSpy.mock.calls.flat().map(String).join(" ");
    expect(logged).toContain(requestId);
    expect(logged).not.toContain(failingKey);
    expect(logged).not.toContain(okKey);
  });
});

describe("notifyExpenseDecided po usunięciu danych autora", () => {
  const baseExpense = {
    id: uuidv7(),
    source: "PERSON" as const,
    accountId: uuidv7(),
    unitId: uuidv7(),
    merchantName: "Hotel Gdańsk",
    documentDate: "2026-11-27",
    currency: "PLN" as const,
    grossAmount: 61_500,
    submittedAt: "2026-11-28T08:00:00.000Z",
    decidedAt: "2026-11-29T09:00:00.000Z",
    rejectionReason: null,
  };

  it("pomija e-mail, gdy katalog jest wczytany i nie zawiera już konta autora", async () => {
    const sendNotification = vi.fn();
    await notifyExpenseDecided(
      {
        organizationId: uuidv7(),
        expense: baseExpense,
        decision: "APPROVED",
        deciderAccountId: uuidv7(),
        directory: {
          people: new Map(),
          peopleByAccount: new Map(),
          leadersByUnit: new Map(),
          unitsByEmployee: new Map(),
        },
      },
      { core: { sendNotification } },
    );
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("wysyła e-mail, gdy konto autora istnieje w katalogu albo katalog jest niedostępny", async () => {
    const sendNotification = vi.fn().mockResolvedValue({ id: uuidv7(), status: "QUEUED", skipReason: null });
    const deciderAccountId = uuidv7();
    await notifyExpenseDecided(
      {
        organizationId: uuidv7(),
        expense: baseExpense,
        decision: "APPROVED",
        deciderAccountId,
        directory: null,
      },
      { core: { sendNotification }, appUrl: "http://fynrafinance.localhost:3700" },
    );
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });
});

describe("event-feed: organization.employee.anonymized", () => {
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

  it("odrzuca transakcję bez metod SQL dla zdarzenia usunięcia osoby", async () => {
    const consumer = createCoreEventConsumer(createMockDb());
    const event = organizationEmployeeAnonymized.create({
      source: "core",
      organizationId: uuidv7(),
      resourceType: "employee",
      resourceId: uuidv7(),
      resourceVersion: 1,
      data: { requestId: uuidv7(), accountId: uuidv7() },
    });
    await expect(consumer.handle(event)).rejects.toThrow("nie pozwala usunąć danych osoby");
  });

  it("ignoruje zdarzenie z nieoczekiwanym source lub resourceType", async () => {
    const sqlText = (call: unknown[] | undefined) =>
      Array.isArray(call?.[0]) ? call[0].join("") : String(call?.[0] ?? "");
    const executeRaw = vi.fn().mockResolvedValue(0);
    const queryRaw = vi.fn().mockResolvedValue([]);
    const consumer = createCoreEventConsumer(
      createMockDb({
        $executeRaw: executeRaw as EventFeedTx["$executeRaw"],
        $queryRaw: queryRaw as EventFeedTx["$queryRaw"],
      }),
    );
    const wrongSource = organizationEmployeeAnonymized.create({
      source: "hirahr",
      organizationId: uuidv7(),
      resourceType: "employee",
      resourceId: uuidv7(),
      resourceVersion: 1,
      data: { requestId: uuidv7(), accountId: null },
    });
    await expect(consumer.handle(wrongSource)).resolves.toBe("processed");
    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(sqlText(executeRaw.mock.calls[0])).toContain("pg_advisory_xact_lock_shared");
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(sqlText(queryRaw.mock.calls[0])).toContain("company_removals");
  });

  it("obsługuje powtórzone zlecenie bez dalszych zmian (INSERT ... ON CONFLICT zwraca 0)", async () => {
    const sqlText = (call: unknown[] | undefined) =>
      Array.isArray(call?.[0]) ? call[0].join("") : String(call?.[0] ?? "");
    const executeRaw = vi.fn().mockResolvedValue(0);
    const queryRaw = vi.fn().mockResolvedValue([]);
    const consumer = createCoreEventConsumer(
      createMockDb({
        $executeRaw: executeRaw as EventFeedTx["$executeRaw"],
        $queryRaw: queryRaw as EventFeedTx["$queryRaw"],
      }),
    );
    const event = organizationEmployeeAnonymized.create({
      source: "core",
      organizationId: uuidv7(),
      resourceType: "employee",
      resourceId: uuidv7(),
      resourceVersion: 1,
      data: { requestId: uuidv7(), accountId: uuidv7() },
    });
    await expect(consumer.handle(event)).resolves.toBe("processed");
    expect(executeRaw).toHaveBeenCalledTimes(2);
    expect(sqlText(executeRaw.mock.calls[0])).toContain("pg_advisory_xact_lock_shared");
    expect(sqlText(executeRaw.mock.calls[1])).toContain("person_removals");
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(sqlText(queryRaw.mock.calls[0])).toContain("company_removals");
  });
});
