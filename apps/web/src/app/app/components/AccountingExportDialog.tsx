"use client";

import type { FynraFinanceClient, Unit } from "@fynrafinance/client";
import { Banner, Button, Checkbox, Dialog, Select } from "@monorise-team/ui";
import { useId, useMemo, useRef, useState, type FormEvent } from "react";
import { orderUnitsAsTree } from "../expense-ui";
import { exportMonthOptions, monthLabel } from "../report-ui";

/** Komunikat z koperty błędu API (`{ error: { message, details } }`) albo komunikat zapasowy. */
async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as {
      error?: { message?: string; details?: { message?: string }[] };
    };
    const details = (body.error?.details ?? []).map((detail) => detail.message).filter(Boolean);
    if (details.length > 0) return details.join(" ");
    if (body.error?.message) return body.error.message;
  } catch {
    // Odpowiedź bez koperty JSON: zostaje komunikat zapasowy.
  }
  return "Nie udało się przygotować eksportu.";
}

/**
 * Okno „Eksport dla biura rachunkowego”: miesiąc, jednostka i „tylko rozliczone”. Pobiera ZIP
 * z `wydatki.csv`, `przychody.csv` i dokumentami, a błąd serwera (np. za duży miesiąc) pokazuje w oknie.
 */
export function AccountingExportDialog({
  client,
  units,
  onClose,
  onDone,
}: {
  client: FynraFinanceClient;
  units: readonly Unit[];
  onClose: () => void;
  onDone: (fileName: string) => void;
}) {
  const formId = useId();
  const { months, defaultMonth } = useMemo(() => exportMonthOptions(), []);
  const orderedUnits = useMemo(() => orderUnitsAsTree(units), [units]);
  const [month, setMonth] = useState(defaultMonth);
  const [unitId, setUnitId] = useState("");
  const [settledOnly, setSettledOnly] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setWorking(true);
    setError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const url = client.exports.accountingUrl({
        month,
        ...(unitId ? { unitId } : {}),
        ...(settledOnly ? { settledOnly: "true" } : {}),
      });
      const response = await fetch(url, { credentials: "same-origin", signal: controller.signal });
      if (!response.ok) {
        setError(await readErrorMessage(response));
        return;
      }
      const blob = await response.blob();
      const fileName = `fynrafinance-${month}.zip`;
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = fileName;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      onDone(fileName);
    } catch (failure) {
      if (failure instanceof DOMException && failure.name === "AbortError") return;
      setError("Brak połączenia z serwerem FynraFinance albo pobieranie zostało przerwane.");
    } finally {
      abortRef.current = null;
      setWorking(false);
    }
  };

  const close = () => {
    abortRef.current?.abort();
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title="Eksport dla biura rachunkowego"
      description="Plik ZIP z wydatkami i przychodami miesiąca (CSV dla Excela i programów księgowych) oraz skanami dokumentów, według daty dokumentu."
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={close}>
            Anuluj
          </Button>
          <Button variant="primary" size="sm" type="submit" form={formId} disabled={working}>
            {working ? "Przygotowuję plik…" : "Pobierz ZIP"}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
        {error ? <Banner tone="danger" message={error} /> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label="Miesiąc" value={month} onChange={(event) => setMonth(event.target.value)} disabled={working}>
            {months.map((value) => (
              <option key={value} value={value}>
                {monthLabel(value)}
              </option>
            ))}
          </Select>
          <Select
            label="Jednostka"
            value={unitId}
            onChange={(event) => setUnitId(event.target.value)}
            disabled={working}
          >
            <option value="">Wszystkie</option>
            {orderedUnits.map(({ unit, depth }) => (
              <option key={unit.id} value={unit.id}>
                {`${"  ".repeat(depth)}${unit.name}`}
              </option>
            ))}
          </Select>
        </div>
        <Checkbox
          label="Tylko rozliczone wydatki"
          checked={settledOnly}
          disabled={working}
          onCheckedChange={(checked) => setSettledOnly(checked === true)}
        />
        <p className="text-xs text-text-tertiary">
          {settledOnly
            ? "Wydatki rozliczone przez księgowość i wszystkie przychody."
            : "Wydatki zaakceptowane i rozliczone oraz wszystkie przychody."}{" "}
          Jednostka obejmuje też jej zespoły. Najwyżej 2000 dokumentów i 2 GB w jednym pliku; większy miesiąc pobierz po
          jednostkach. Każdy eksport zostawia wpis w dzienniku firmy.
        </p>
      </form>
    </Dialog>
  );
}
