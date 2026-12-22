import "server-only";
import { FYNRAFINANCE_PERMISSIONS } from "@fynrafinance/contracts";
import { withOrganizationSystem, withUser, type Tx } from "@fynrafinance/db";
import { createStorageLimit, type StorageAllowance, type StorageLimit } from "@monorise-team/sdk";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { getUsageCoreClient } from "./core";
import { getDb } from "./db";
import { formatStorageLimitMessage } from "./document-helpers";

/**
 * Wspólny limit miejsca na pliki firmy (K-22, ADR-0121). Core zna limit firmy i sumę plików ze wszystkich aplikacji,
 * a FynraFinance zgłasza mu swoją sumę i w odpowiedzi dostaje, ile może zająć. Pamięć na minutę, odstępy między raportami
 * i zachowanie przy awarii Core (plik jest przyjmowany) są w `createStorageLimit` z `@monorise-team/sdk`.
 */

/** Suma dokumentów wydatków i przychodów firmy z kontekstu RLS transakcji. */
async function sumDocuments(tx: Tx): Promise<number> {
  const expenses = await tx.expenseDocument.aggregate({ _sum: { sizeBytes: true } });
  const incomes = await tx.incomeDocument.aggregate({ _sum: { sizeBytes: true } });
  return (expenses._sum.sizeBytes ?? 0) + (incomes._sum.sizeBytes ?? 0);
}

// Jeden pomocnik na proces: osobne kopie modułów (trasy, instrumentacja, HMR) mają widzieć te same raporty i odstępy
const processGlobal = globalThis as typeof globalThis & { __fynrafinanceStorageLimit?: StorageLimit };

function getStorageLimit(): StorageLimit {
  processGlobal.__fynrafinanceStorageLimit ??= createStorageLimit({
    core: { reportProductUsage: (request) => getUsageCoreClient().reportProductUsage(request) },
    productKey: FYNRAFINANCE_PERMISSIONS.product,
    measure: (organizationId) => withOrganizationSystem(getDb(), organizationId, sumDocuments),
    onError: (error, organizationId) => {
      console.warn(
        `[fynrafinance.storage] Nie udało się zgłosić zużycia miejsca firmy ${organizationId} do MonoriseCore:`,
        error instanceof Error ? error.message : error,
      );
    },
  });
  return processGlobal.__fynrafinanceStorageLimit;
}

function assertFits(usedBytes: number, sizeBytes: number, allowance: StorageAllowance): void {
  if (usedBytes + sizeBytes > allowance.quotaBytes) {
    throw new ApiFailure(409, "STORAGE_QUOTA_EXCEEDED", formatStorageLimitMessage(allowance.limitBytes));
  }
}

/**
 * Szybkie sprawdzenie przed zapisem pliku w S3. Zwraca przydział firmy dla `claimStorage` albo `null`, gdy Core nie
 * odpowiada: wtedy dokument jest przyjmowany.
 */
export async function checkStorage(caller: Caller, sizeBytes: number): Promise<StorageAllowance | null> {
  const allowance = await getStorageLimit().allowance(caller.organizationId);
  if (allowance !== null) assertFits(await withUser(getDb(), caller, sumDocuments), sizeBytes, allowance);
  return allowance;
}

/**
 * Ostateczne sprawdzenie w transakcji, która zapisuje dokument. Blokada doradcza na firmę ustawia równoległe zapisy
 * w kolejce, więc razem nie przekroczą przydziału. Dopisuje też firmę do listy przeliczanej raz na dobę.
 */
export async function claimStorage(
  tx: Tx,
  organizationId: string,
  sizeBytes: number,
  allowance: StorageAllowance | null,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('fynrafinance:storage:' || ${organizationId}, 0))`;
  if (allowance !== null) assertFits(await sumDocuments(tx), sizeBytes, allowance);
  await tx.documentOrganization.createMany({ data: [{ organizationId }], skipDuplicates: true });
}

/** Po dodaniu albo usunięciu dokumentu: zgłoszenie nowej sumy do Core w tle, najwyżej raz na minutę na firmę. */
export function reportStorageChange(organizationId: string): void {
  getStorageLimit().changed(organizationId);
}

/** Przelicza i zgłasza po kolei wskazane firmy (zadanie w tle raz na dobę). */
export function reportStorageUsage(organizationIds: Iterable<string>): Promise<void> {
  return getStorageLimit().reportAll(organizationIds);
}

/** Zapomina zapamiętany stan firm (testy). */
export function resetStorageLimitForTests(): void {
  processGlobal.__fynrafinanceStorageLimit = undefined;
}
