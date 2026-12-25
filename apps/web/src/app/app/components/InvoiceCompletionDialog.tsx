"use client";

import type { Expense, ExpenseCategory, FynraFinanceClient, Unit } from "@fynrafinance/client";
import { Banner, Button, Dialog, Select } from "@monorise-team/ui";
import { useId, useMemo, useState, type FormEvent } from "react";
import { formatApiError, formatMoney, orderUnitsAsTree } from "../expense-ui";

/**
 * Uzupełnienie faktury za Monorise (ADR-0127): osoba wybiera tylko jednostkę i kategorię, bo pozostałe dane są
 * z faktury. Zapis od razu składa wydatek do akceptacji.
 */
export function InvoiceCompletionDialog({
  client,
  expense,
  units,
  categories,
  onClose,
  onSaved,
}: {
  client: FynraFinanceClient;
  expense: Expense;
  units: readonly Unit[];
  categories: readonly ExpenseCategory[];
  onClose: () => void;
  onSaved: (expense: Expense) => void;
}) {
  const formId = useId();
  const orderedUnits = useMemo(() => orderUnitsAsTree(units), [units]);
  const activeCategories = useMemo(() => categories.filter((category) => category.active), [categories]);
  const [unitId, setUnitId] = useState(expense.unitId ?? "");
  const [categoryId, setCategoryId] = useState(expense.categoryId ?? "");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Zamknięta jednostka albo wyłączona kategoria nie ma opcji na liście, więc trzeba wybrać nową
  const chosenUnitId = units.some((unit) => unit.id === unitId) ? unitId : "";
  const chosenCategoryId = activeCategories.some((category) => category.id === categoryId) ? categoryId : "";

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!chosenUnitId || !chosenCategoryId) {
      setError("Wybierz jednostkę i kategorię.");
      return;
    }
    setWorking(true);
    setError(null);
    try {
      await client.expenses.update(expense.id, { unitId: chosenUnitId, categoryId: chosenCategoryId });
      onSaved(await client.expenses.submit(expense.id));
    } catch (failure) {
      setError(formatApiError(failure, "Nie udało się złożyć faktury do akceptacji."));
      setWorking(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !working) onClose();
      }}
      title="Uzupełnij fakturę za Monorise"
      description={`${expense.documentNumber ?? "Faktura"} · ${formatMoney(expense.grossAmount, expense.currency)}`}
      className="max-w-md"
      footer={
        <>
          <Button variant="ghost" size="sm" disabled={working} onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" size="sm" type="submit" form={formId} disabled={working}>
            {working ? "Składanie…" : "Złóż do akceptacji"}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
        {error ? <Banner tone="danger" message={error} /> : null}
        <Select
          label="Jednostka"
          value={chosenUnitId}
          hint={units.length === 0 ? "Najpierw dodaj jednostkę firmy w Monorise Portal." : undefined}
          onChange={(event) => setUnitId(event.target.value)}
        >
          <option value="">Wybierz jednostkę</option>
          {orderedUnits.map(({ unit, depth }) => (
            <option key={unit.id} value={unit.id}>
              {`${"\u00a0\u00a0".repeat(depth)}${unit.name}`}
            </option>
          ))}
        </Select>
        <Select
          label="Kategoria"
          value={chosenCategoryId}
          hint={activeCategories.length === 0 ? "Najpierw dodaj kategorię w Ustawieniach." : undefined}
          onChange={(event) => setCategoryId(event.target.value)}
        >
          <option value="">Wybierz kategorię</option>
          {activeCategories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </Select>
        <p className="text-xs text-text-tertiary">
          {expense.correction
            ? "Dane z korekty są takie jak w KSeF i nie można ich zmienić."
            : "To samo dostaną pozostałe faktury, które czekają, i wszystkie następne. Dane z faktury są takie jak w KSeF i nie można ich zmienić."}
        </p>
      </form>
    </Dialog>
  );
}
