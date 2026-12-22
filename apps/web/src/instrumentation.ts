/**
 * Punkt startowy serwera Next.js: w środowisku Node.js uruchamia cykliczne odpytywanie kanału zdarzeń Core,
 * przeliczanie zużycia miejsca na pliki raz na dobę (K-22, ADR-0121) oraz potwierdzanie usunięcia danych osób
 * (K-26, ADR-0120).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ startCoreEventPolling }, { startStorageUsageJob }, { startPersonRemovals }] = await Promise.all([
      import("./server/event-feed"),
      import("./server/storage-usage-job"),
      import("./server/person-removals"),
    ]);
    startCoreEventPolling();
    startStorageUsageJob();
    startPersonRemovals();
  }
}
