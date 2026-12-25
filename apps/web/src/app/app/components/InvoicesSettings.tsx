"use client";

import type { CompanySettings, FynraFinanceClient } from "@fynrafinance/client";
import { Banner, Card, Skeleton, Switch, useToast } from "@monorise-team/ui";
import { useCallback, useState } from "react";
import { formatApiError } from "../expense-ui";
import { useLoad } from "./use-load";

/** Wyłącznik automatycznych wydatków z faktur za Monorise (ADR-0127), dla całej firmy (`settings.manage`). */
export function InvoicesSettings({ client }: { client: FynraFinanceClient }) {
  const toast = useToast();
  const [saved, setSaved] = useState<CompanySettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const loaded = useLoad(
    useCallback(() => client.settings.get(), [client]),
    "settings",
    "Nie udało się wczytać ustawień firmy.",
  );
  const settings = saved ?? loaded.value;

  const handleChange = async (monoriseInvoices: boolean) => {
    setSaving(true);
    setSaveError(null);
    try {
      setSaved(await client.settings.update({ monoriseInvoices }));
      toast.toast({
        tone: "success",
        title: monoriseInvoices
          ? "Faktury za Monorise będą same trafiać do wydatków."
          : "Faktury za Monorise nie będą trafiać do wydatków.",
      });
    } catch (failure) {
      setSaveError(formatApiError(failure, "Nie udało się zapisać ustawienia."));
    } finally {
      setSaving(false);
    }
  };

  const error = saveError ?? loaded.error;
  return (
    <Card surface="middle" className="flex flex-col gap-4 p-5">
      {error ? <Banner tone="danger" message={error} /> : null}
      {settings ? (
        <Switch
          label="Dodawaj faktury za Monorise do wydatków"
          description="Każda nowa faktura za abonament Monorise sama staje się wydatkiem, z kwotami, numerem KSeF i plikiem PDF. Po wyłączeniu następne faktury znajdziesz tylko w Monorise Portal, a wydatki, które już są, zostają."
          checked={settings.monoriseInvoices}
          disabled={saving}
          onCheckedChange={(checked) => void handleChange(checked)}
        />
      ) : loaded.error ? null : (
        <Skeleton className="h-14" />
      )}
    </Card>
  );
}
