/**
 * Punkt startowy serwera Next.js: w środowisku Node.js uruchamia cykliczne odpytywanie kanału zdarzeń Core
 * i przeliczanie zużycia miejsca na pliki raz na dobę (K-22, ADR-0121).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ startCoreEventPolling }, { startStorageUsageJob }] = await Promise.all([
      import("./server/event-feed"),
      import("./server/storage-usage-job"),
    ]);
    startCoreEventPolling();
    startStorageUsageJob();
  }
}
