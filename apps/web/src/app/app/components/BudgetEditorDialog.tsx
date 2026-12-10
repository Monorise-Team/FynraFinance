"use client";

import {
  BUDGET_PERIODS,
  type Budget,
  type BudgetPeriod,
  type ExpenseCategory,
  type FynraFinanceClient,
  type Unit,
} from "@fynrafinance/client";
import { Banner, Button, Checkbox, Dialog, Select, TextArea, TextField } from "@monorise-team/ui";
import { useId, useMemo, useState, type FormEvent } from "react";
import { BUDGET_PERIOD_LABELS, budgetPeriodStarts, currentYearInPoland, defaultBudgetPeriodStart } from "../budget-ui";
import { formatApiError, formatMoney, minorToInput, orderUnitsAsTree, parseMoneyInput } from "../expense-ui";

interface FormState {
  unitId: string;
  categoryId: string;
  period: BudgetPeriod;
  year: number;
  periodStart: string;
  wholeYear: boolean;
  amount: string;
  note: string;
}

/**
 * Formularz „Ustaw budżet”: jednostka, kategoria kosztów (albo wszystkie wydatki), okres i kwota netto
 * w złotych. Budżet miesięczny albo kwartalny można od razu ustawić na każdy okres roku.
 * Przy zapisanym budżecie (`budget`) zmienia się tylko kwota i notatka.
 */
export function BudgetEditorDialog({
  client,
  budget,
  units,
  myUnitIds,
  categories,
  defaultYear,
  onClose,
  onSaved,
}: {
  client: FynraFinanceClient;
  budget: Budget | null;
  units: readonly Unit[];
  myUnitIds: readonly string[];
  categories: readonly ExpenseCategory[];
  defaultYear: number;
  onClose: () => void;
  onSaved: (budgets: Budget[], created: boolean) => void;
}) {
  const formId = useId();
  const [form, setForm] = useState<FormState>(() => {
    const year = defaultYear || currentYearInPoland();
    return {
      unitId: budget?.unitId ?? myUnitIds[0] ?? "",
      categoryId: budget?.categoryId ?? "",
      period: budget?.period ?? "QUARTER",
      year: budget ? Number(budget.periodStart.slice(0, 4)) : year,
      periodStart: budget?.periodStart ?? defaultBudgetPeriodStart("QUARTER", year),
      wholeYear: false,
      amount: minorToInput(budget?.amount),
      note: budget?.note ?? "",
    };
  });
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const orderedUnits = useMemo(() => orderUnitsAsTree(units), [units]);
  const activeCategories = useMemo(() => categories.filter((category) => category.active), [categories]);
  const starts = useMemo(() => budgetPeriodStarts(form.period, form.year), [form.period, form.year]);
  const amountMinor = parseMoneyInput(form.amount);
  const amountError =
    amountMinor !== null && (Number.isNaN(amountMinor) || amountMinor <= 0)
      ? "Wpisz kwotę większą od zera, np. 12 000"
      : undefined;
  const editing = budget !== null;
  const periodsCount = form.wholeYear ? starts.length : 1;

  const setPeriod = (period: BudgetPeriod) => {
    setForm((previous) => ({
      ...previous,
      period,
      periodStart: defaultBudgetPeriodStart(period, previous.year),
      wholeYear: period === "YEAR" ? false : previous.wholeYear,
    }));
  };

  const setYear = (year: number) => {
    setForm((previous) => ({ ...previous, year, periodStart: defaultBudgetPeriodStart(previous.period, year) }));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (amountMinor === null || Number.isNaN(amountMinor) || amountMinor <= 0) {
      setError("Podaj kwotę budżetu większą od zera.");
      return;
    }
    if (!editing && !form.unitId) {
      setError("Wybierz jednostkę.");
      return;
    }
    setWorking(true);
    setError(null);
    const note = form.note.trim() === "" ? null : form.note.trim();
    try {
      if (budget) {
        const updated = await client.budgets.update(budget.id, { amount: amountMinor, note });
        onSaved([updated], false);
      } else {
        const created = await client.budgets.create({
          unitId: form.unitId,
          categoryId: form.categoryId || null,
          period: form.period,
          periodStart: form.wholeYear ? `${form.year}-01-01` : form.periodStart,
          amount: amountMinor,
          note,
          ...(form.wholeYear ? { wholeYear: true } : {}),
        });
        onSaved(created, true);
      }
    } catch (failure) {
      setError(formatApiError(failure, "Nie udało się zapisać budżetu."));
    } finally {
      setWorking(false);
    }
  };

  const years = [
    currentYearInPoland() - 1,
    currentYearInPoland(),
    currentYearInPoland() + 1,
    currentYearInPoland() + 2,
  ];
  if (!years.includes(form.year)) years.push(form.year);
  years.sort((a, b) => a - b);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !working) onClose();
      }}
      title={editing ? "Zmień budżet" : "Ustaw budżet"}
      description={
        editing
          ? `${budget.unitName ?? "Jednostka"} · ${budget.categoryName ?? "Wszystkie wydatki"} · ${budget.periodLabel}`
          : "Kwota netto w złotych. Liczą się wydatki zaakceptowane i rozliczone z jednostki i jej zespołów, według daty dokumentu."
      }
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" size="sm" disabled={working} onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" size="sm" type="submit" form={formId} disabled={working}>
            {working
              ? "Zapisywanie…"
              : editing
                ? "Zapisz zmiany"
                : periodsCount > 1
                  ? `Ustaw ${periodsCount} budżety`
                  : "Ustaw budżet"}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
        {error ? <Banner tone="danger" message={error} /> : null}

        {editing ? null : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Select
                label="Jednostka"
                value={form.unitId}
                onChange={(event) => setForm((previous) => ({ ...previous, unitId: event.target.value }))}
              >
                <option value="">Wybierz jednostkę</option>
                {orderedUnits.map(({ unit, depth }) => (
                  <option key={unit.id} value={unit.id}>
                    {`${"  ".repeat(depth)}${unit.name}`}
                  </option>
                ))}
              </Select>
              <Select
                label="Kategoria kosztów"
                value={form.categoryId}
                hint={form.categoryId ? undefined : "Bez kategorii budżet obejmuje wszystkie wydatki jednostki."}
                onChange={(event) => setForm((previous) => ({ ...previous, categoryId: event.target.value }))}
              >
                <option value="">Wszystkie wydatki</option>
                {activeCategories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </Select>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <Select
                label="Okres"
                value={form.period}
                onChange={(event) => setPeriod(event.target.value as BudgetPeriod)}
              >
                {BUDGET_PERIODS.map((value) => (
                  <option key={value} value={value}>
                    {BUDGET_PERIOD_LABELS[value]}
                  </option>
                ))}
              </Select>
              <Select label="Rok" value={String(form.year)} onChange={(event) => setYear(Number(event.target.value))}>
                {years.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </Select>
              {form.period === "YEAR" ? null : (
                <Select
                  label={form.period === "MONTH" ? "Miesiąc" : "Kwartał"}
                  value={form.periodStart}
                  disabled={form.wholeYear}
                  onChange={(event) => setForm((previous) => ({ ...previous, periodStart: event.target.value }))}
                >
                  {starts.map((start) => (
                    <option key={start.value} value={start.value}>
                      {start.label}
                    </option>
                  ))}
                </Select>
              )}
            </div>

            {form.period === "YEAR" ? null : (
              <Checkbox
                label={
                  form.period === "MONTH"
                    ? `Ta sama kwota na każdy miesiąc ${form.year} (12 budżetów)`
                    : `Ta sama kwota na każdy kwartał ${form.year} (4 budżety)`
                }
                checked={form.wholeYear}
                onCheckedChange={(checked) => setForm((previous) => ({ ...previous, wholeYear: checked === true }))}
              />
            )}
          </>
        )}

        <TextField
          label={periodsCount > 1 ? "Kwota netto na każdy okres (zł)" : "Kwota netto (zł)"}
          inputMode="decimal"
          placeholder="Np. 12 000"
          value={form.amount}
          error={amountError}
          hint={
            amountMinor !== null && !amountError && periodsCount > 1
              ? `Razem w roku: ${formatMoney(amountMinor * periodsCount)}`
              : undefined
          }
          onChange={(event) => setForm((previous) => ({ ...previous, amount: event.target.value }))}
        />
        <TextArea
          label="Notatka"
          hint="Opcjonalnie, np. „Plan zakupów folii i palet”"
          rows={2}
          maxLength={500}
          value={form.note}
          onChange={(event) => setForm((previous) => ({ ...previous, note: event.target.value }))}
        />
        {editing ? (
          <p className="text-xs text-text-tertiary">
            Po podniesieniu kwoty ostrzeżenia o 80% i 100% mogą przyjść ponownie, gdy wydatki znów do nich dojdą.
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
