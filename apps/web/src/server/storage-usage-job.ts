import "server-only";
import type { PrismaClient } from "@fynrafinance/db";
import { config } from "./config";
import { getDb } from "./db";
import { reportStorageUsage } from "./storage-limit";

/** Pierwsze przeliczenie minutę po starcie procesu, żeby proces uruchamiany częściej niż raz na dobę też je zrobił. */
const FIRST_RUN_DELAY_MS = 60_000;

/**
 * Przeliczenie zużycia miejsca raz na dobę (K-22, ADR-0121): wyrównuje raporty, które nie dotarły do Core, np. gdy
 * proces zamknięto przed wysłaniem. Firmy z `document_organizations` (bez RLS), suma każdej z nich pod jej RLS.
 */
export async function runStorageUsageJobOnce(
  options: { readonly db?: PrismaClient; readonly organizationIds?: readonly string[] } = {},
): Promise<void> {
  const organizations = await (options.db ?? getDb()).documentOrganization.findMany({
    ...(options.organizationIds !== undefined
      ? { where: { organizationId: { in: [...options.organizationIds] } } }
      : {}),
    select: { organizationId: true },
    orderBy: { organizationId: "asc" },
  });
  await reportStorageUsage(organizations.map((row) => row.organizationId));
}

// Strażnik „jedno zadanie na proces” we wspólnym obiekcie procesu (osobne kopie modułów w Next.js, HMR)
const processGlobal = globalThis as typeof globalThis & { __fynrafinanceStopStorageUsageJob?: (() => void) | null };

/** Uruchamia przeliczanie zużycia miejsca raz na proces, gdy `config.storageUsageIntervalMs > 0`. */
export function startStorageUsageJob(): () => void {
  if (processGlobal.__fynrafinanceStopStorageUsageJob) return processGlobal.__fynrafinanceStopStorageUsageJob;
  const intervalMs = config.storageUsageIntervalMs;
  if (intervalMs <= 0) return () => {};

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      void runStorageUsageJobOnce()
        .catch((error: unknown) => {
          console.error("[fynrafinance.storage] Nieoczekiwany błąd przeliczania zużycia miejsca:", error);
        })
        .finally(() => schedule(intervalMs));
    }, delayMs);
    timer.unref?.();
  };
  schedule(Math.min(FIRST_RUN_DELAY_MS, intervalMs));

  const stop = () => {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (processGlobal.__fynrafinanceStopStorageUsageJob === stop)
      processGlobal.__fynrafinanceStopStorageUsageJob = null;
  };
  processGlobal.__fynrafinanceStopStorageUsageJob = stop;
  return stop;
}
