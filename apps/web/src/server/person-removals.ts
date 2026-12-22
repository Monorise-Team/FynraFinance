import "server-only";
import { documentRetentionUntil, FYNRAFINANCE_PERMISSIONS } from "@fynrafinance/contracts";
import { applyPersonRemovalScope, type PrismaClient, type Tx } from "@fynrafinance/db";
import { CoreApiError, createPersonRemovals, type PersonRemoval, type PersonRemovals } from "@monorise-team/sdk";
import { config } from "./config";
import { getDataRequestsCoreClient } from "./core";
import { CoreMachineTokenError } from "./core-machine";
import { getDb } from "./db";
import { deleteObject } from "./file-storage";
import { reportStorageChange } from "./storage-limit";

/**
 * Usunięcie danych osoby (K-26, ADR-0120). Core zastępuje imię i nazwisko wpisem „Usunięta osoba #1”,
 * a FynraFinance od razu usuwa szkice, odrzucone wydatki (z plikami przez kolejkę), wpisy skrzynki, sesje
 * oraz notatki o dawnym odrzuceniu na zatrzymanych wydatkach. Wydatki SUBMITTED, APPROVED i SETTLED zostają
 * do końca przechowywania najpóźniejszego dokumentu (`documentRetentionUntil`, ten sam termin co na ekranach),
 * a potem znikają ich dokumenty i opisy; kwoty zostają do raportów firmy.
 */

const RETENTION_REASON = "ACCOUNTING_DOCUMENTS" as const;
const FILE_DELETE_BATCH_SIZE = 100;

type RawTx = Pick<Tx, "$executeRaw" | "$queryRaw">;

export interface RemovedPerson {
  readonly requestId: string;
  readonly organizationId: string;
  readonly employeeId: string;
  /** Dawne konto osoby; `null`, gdy nie miała konta w Core. */
  readonly accountId: string | null;
}

function describeRemovalError(error: unknown): string {
  if (error instanceof CoreApiError) {
    return `CoreApiError (HTTP ${error.status}, ${error.code})`;
  }
  if (error instanceof CoreMachineTokenError) {
    const parts = [error.status !== undefined ? `HTTP ${error.status}` : null, error.code ?? null].filter(Boolean);
    return parts.length > 0 ? `CoreMachineTokenError (${parts.join(", ")})` : "CoreMachineTokenError";
  }
  return error instanceof Error ? error.name : "UnknownError";
}

/** Data najpóźniejszego dokumentu spośród zatrzymanych wydatków osoby albo `null`, gdy ich nie ma. */
async function lastRetainedDocumentDate(tx: RawTx, organizationId: string, accountId: string): Promise<string | null> {
  const [row] = await tx.$queryRaw<{ date: string | null }[]>`
    SELECT max("document_date")::text AS "date"
    FROM "public"."expenses"
    WHERE "organization_id" = ${organizationId}::uuid
      AND "account_id" = ${accountId}::uuid
      AND "status" IN ('SUBMITTED', 'APPROVED', 'SETTLED')`;
  return row?.date ?? null;
}

/** Od razu czyści na zatrzymanych wydatkach notatki o dawnym odrzuceniu (sam powód baza trzyma tylko przy `REJECTED`). */
async function clearRejectionNotes(tx: RawTx, organizationId: string, accountId: string): Promise<void> {
  await tx.$executeRaw`UPDATE "public"."expense_events" ev
    SET "note" = NULL
    FROM "public"."expenses" e
    WHERE ev."organization_id" = ${organizationId}::uuid
      AND ev."type" = 'REJECTED'
      AND ev."note" IS NOT NULL
      AND e."organization_id" = ev."organization_id"
      AND e."id" = ev."expense_id"
      AND e."account_id" = ${accountId}::uuid`;
}

/**
 * Po terminie przechowywania kolejkuje pliki pozostałych dokumentów, usuwa wiersze dokumentów (oraz ewentualne
 * wydatki odrzucone już po zdarzeniu usunięcia) i czyści opisy, numery dokumentów oraz wszystkie notatki historii.
 * Kontrahent, kategoria, jednostka, data dokumentu i kwoty zostają, żeby raporty firmy się zgadzały.
 */
async function purgeRetainedExpenses(
  tx: RawTx,
  requestId: string,
  organizationId: string,
  accountId: string,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "public"."person_removal_files" ("storage_key", "request_id", "organization_id")
    SELECT d."storage_key", ${requestId}::uuid, d."organization_id"
    FROM "public"."expense_documents" d
    JOIN "public"."expenses" e
      ON e."organization_id" = d."organization_id" AND e."id" = d."expense_id"
    WHERE e."organization_id" = ${organizationId}::uuid AND e."account_id" = ${accountId}::uuid
    ON CONFLICT ("storage_key") DO NOTHING`;
  await tx.$executeRaw`DELETE FROM "public"."expenses"
    WHERE "organization_id" = ${organizationId}::uuid
      AND "account_id" = ${accountId}::uuid
      AND "status" IN ('DRAFT', 'REJECTED')`;
  await tx.$executeRaw`DELETE FROM "public"."expense_documents" d
    USING "public"."expenses" e
    WHERE d."organization_id" = e."organization_id"
      AND d."expense_id" = e."id"
      AND e."organization_id" = ${organizationId}::uuid
      AND e."account_id" = ${accountId}::uuid`;
  await tx.$executeRaw`UPDATE "public"."expenses"
    SET "description" = NULL, "document_number" = NULL
    WHERE "organization_id" = ${organizationId}::uuid
      AND "account_id" = ${accountId}::uuid
      AND ("description" IS NOT NULL OR "document_number" IS NOT NULL)`;
  await tx.$executeRaw`UPDATE "public"."expense_lines" l
    SET "description" = NULL
    FROM "public"."expenses" e
    WHERE l."organization_id" = e."organization_id"
      AND l."expense_id" = e."id"
      AND e."organization_id" = ${organizationId}::uuid
      AND e."account_id" = ${accountId}::uuid
      AND l."description" IS NOT NULL`;
  await tx.$executeRaw`UPDATE "public"."expense_events" ev
    SET "note" = NULL
    FROM "public"."expenses" e
    WHERE ev."organization_id" = e."organization_id"
      AND ev."expense_id" = e."id"
      AND e."organization_id" = ${organizationId}::uuid
      AND e."account_id" = ${accountId}::uuid
      AND ev."note" IS NOT NULL`;
}

/**
 * Usuwa dane osoby w transakcji odbioru zdarzenia i zapisuje zlecenie. Core dowie się o wyniku z pętli w tle
 * (`startPersonRemovals`), dopiero gdy kolejka plików zlecenia jest pusta. Powtórzone zlecenie nic nie zmienia.
 */
export async function removePersonInTx(tx: RawTx, person: RemovedPerson, now: Date = new Date()): Promise<void> {
  const { requestId, organizationId, employeeId, accountId } = person;
  const added = await tx.$executeRaw`
    INSERT INTO "public"."person_removals" ("request_id", "organization_id", "employee_id", "account_id")
    VALUES (${requestId}::uuid, ${organizationId}::uuid, ${employeeId}::uuid, ${accountId}::uuid)
    ON CONFLICT DO NOTHING`;
  if (added === 0) return;

  if (accountId === null) return;

  await tx.$executeRaw`DELETE FROM "auth"."sessions" WHERE "account_id" = ${accountId}::uuid`;
  await applyPersonRemovalScope(tx, organizationId, accountId);

  await tx.$executeRaw`DELETE FROM "public"."inbox_items"
    WHERE "organization_id" = ${organizationId}::uuid AND "recipient_account_id" = ${accountId}::uuid`;

  await tx.$executeRaw`
    INSERT INTO "public"."person_removal_files" ("storage_key", "request_id", "organization_id")
    SELECT d."storage_key", ${requestId}::uuid, d."organization_id"
    FROM "public"."expense_documents" d
    JOIN "public"."expenses" e
      ON e."organization_id" = d."organization_id" AND e."id" = d."expense_id"
    WHERE e."organization_id" = ${organizationId}::uuid
      AND e."account_id" = ${accountId}::uuid
      AND e."status" IN ('DRAFT', 'REJECTED')
    ON CONFLICT ("storage_key") DO NOTHING`;
  await tx.$executeRaw`DELETE FROM "public"."expenses"
    WHERE "organization_id" = ${organizationId}::uuid
      AND "account_id" = ${accountId}::uuid
      AND "status" IN ('DRAFT', 'REJECTED')`;

  const retainedUntil = documentRetentionUntil(await lastRetainedDocumentDate(tx, organizationId, accountId));
  if (retainedUntil === null) return;

  if (retainedUntil < now.toISOString().slice(0, 10)) {
    await purgeRetainedExpenses(tx, requestId, organizationId, accountId);
    return;
  }

  await clearRejectionNotes(tx, organizationId, accountId);
  await tx.$executeRaw`UPDATE "public"."person_removals"
    SET "retained_until" = ${retainedUntil}::date
    WHERE "request_id" = ${requestId}::uuid`;
}

/**
 * Usuwa z magazynu S3 pliki z kolejki `person_removal_files` porcjami. Wiersz znika dopiero po udanym usunięciu
 * obiektu (S3 zgłasza sukces także dla obiektu, którego już nie ma). Błąd jednego pliku nie przerywa pozostałych i nie rzuca wyjątku;
 * ostrzeżenie w logu nie zawiera klucza pliku ani danych osoby. Po zakończeniu zgłasza zmianę zużycia raz na firmę.
 */
export async function deleteRemovedFiles(db: PrismaClient = getDb()): Promise<void> {
  const deletedOrgs = new Set<string>();
  let cursor: string | null = null;

  for (;;) {
    const batch: { storageKey: string; requestId: string; organizationId: string }[] =
      await db.personRemovalFile.findMany({
        ...(cursor !== null ? { where: { storageKey: { gt: cursor } } } : {}),
        select: { storageKey: true, requestId: true, organizationId: true },
        orderBy: { storageKey: "asc" },
        take: FILE_DELETE_BATCH_SIZE,
      });
    if (batch.length === 0) break;

    for (const file of batch) {
      try {
        await deleteObject(file.storageKey);
        await db.personRemovalFile.deleteMany({ where: { storageKey: file.storageKey } });
        deletedOrgs.add(file.organizationId);
      } catch (error) {
        const label = error instanceof Error ? error.name : "UnknownError";
        console.warn(
          `[fynrafinance.person-removals] Nie udało się usunąć pliku zlecenia ${file.requestId} (${label}); próba wróci później.`,
        );
      }
    }

    cursor = batch[batch.length - 1]!.storageKey;
    if (batch.length < FILE_DELETE_BATCH_SIZE) break;
  }

  for (const organizationId of deletedOrgs) {
    reportStorageChange(organizationId);
  }
}

/** Zlecenia usunięcia danych w bazie FynraFinance dla `createPersonRemovals`. */
export function createPersonRemovalStore(db: PrismaClient) {
  const list = async (where: NonNullable<Parameters<PrismaClient["personRemoval"]["findMany"]>[0]>["where"]) => {
    const rows = await db.personRemoval.findMany({ where, orderBy: { requestId: "asc" } });
    return rows.map(({ requestId, organizationId, employeeId, retainedUntil }): PersonRemoval => ({
      requestId,
      organizationId,
      employeeId,
      retention: retainedUntil
        ? {
            reason: RETENTION_REASON,
            until: retainedUntil.toISOString().slice(0, 10),
          }
        : null,
    }));
  };
  return {
    listExpired: (today: string) => list({ retainedUntil: { lt: new Date(today) } }),
    listUnconfirmed: async () => {
      await deleteRemovedFiles(db);
      return list({ confirmedAt: null, files: { none: {} } });
    },
    purge: ({ requestId, organizationId }: PersonRemoval) =>
      db.$transaction(async (tx) => {
        const updated = await tx.personRemoval.update({
          where: { requestId },
          data: { retainedUntil: null, confirmedAt: null },
          select: { accountId: true },
        });
        if (updated.accountId === null) return;
        await applyPersonRemovalScope(tx, organizationId, updated.accountId);
        await purgeRetainedExpenses(tx, requestId, organizationId, updated.accountId);
      }),
    markConfirmed: async ({ requestId, retention }: PersonRemoval) => {
      await db.personRemoval.updateMany({
        where: { requestId, retainedUntil: retention ? new Date(retention.until) : null },
        data: { confirmedAt: new Date() },
      });
    },
  };
}

export function createFynraFinancePersonRemovals(
  options: { now?: () => number; db?: PrismaClient } = {},
): PersonRemovals {
  return createPersonRemovals({
    core: { completeProductDataRequest: (request) => getDataRequestsCoreClient().completeProductDataRequest(request) },
    productKey: FYNRAFINANCE_PERMISSIONS.product,
    store: createPersonRemovalStore(options.db ?? getDb()),
    intervalMs: config.personRemovalsIntervalMs,
    ...(options.now ? { now: options.now } : {}),
    onError: (error, removal) => {
      console.warn(
        `[fynrafinance.person-removals] Zlecenie ${removal?.requestId ?? "(odczyt z bazy)"} wróci później (${describeRemovalError(error)}).`,
      );
    },
  });
}

// Jedna pętla na proces, także przy osobnych kopiach modułów w Next.js i przeładowaniu w development.
const processGlobal = globalThis as typeof globalThis & { __fynrafinanceStopPersonRemovals?: (() => void) | null };

/** Potwierdza zlecenia w Core i usuwa dokumenty oraz opisy po terminie, gdy `config.personRemovalsIntervalMs > 0`. */
export function startPersonRemovals(): void {
  if (processGlobal.__fynrafinanceStopPersonRemovals || config.personRemovalsIntervalMs <= 0) return;
  processGlobal.__fynrafinanceStopPersonRemovals = createFynraFinancePersonRemovals().start();
}
