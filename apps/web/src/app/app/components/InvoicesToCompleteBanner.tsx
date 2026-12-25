"use client";

import type { FynraFinanceClient } from "@fynrafinance/client";
import { Banner } from "@monorise-team/ui";
import { useCallback } from "react";
import { useLoad } from "./use-load";

/**
 * Pasek „Faktura za Monorise czeka na uzupełnienie” dla osoby, która wybiera jednostkę i kategorię (ADR-0127).
 * Bez takich faktur i przy błędzie wczytywania nic nie pokazuje.
 */
export function InvoicesToCompleteBanner({
  client,
  version,
  onShow,
}: {
  client: FynraFinanceClient;
  version: number;
  onShow: () => void;
}) {
  const waiting = useLoad(
    useCallback(() => client.expenses.list({ scope: "all", toComplete: "true", limit: 2 }), [client]),
    String(version),
    "Nie udało się wczytać faktur za Monorise.",
  );
  const count = waiting.value?.items.length ?? 0;
  if (count === 0) return null;
  return (
    <Banner
      tone="accent"
      title={count === 1 ? "Faktura za Monorise czeka na uzupełnienie" : "Faktury za Monorise czekają na uzupełnienie"}
      message="Wybierz jednostkę i kategorię. Następne faktury dostaną to samo i od razu trafią do akceptacji."
      action={{ label: "Pokaż", onClick: onShow }}
    />
  );
}
