"use client";

import type { Budget, BudgetExpense, FynraFinanceClient } from "@fynrafinance/client";
import { Badge, Banner, Button, ConfirmDialog, Dialog, Skeleton, useToast } from "@monorise-team/ui";
import { Pencil, Trash2 } from "lucide-react";
import { useCallback, useState } from "react";
import { BUDGET_LEVEL_TONES, budgetLevel, expensesCountLabel } from "../budget-ui";
import { EXPENSE_STATUS_LABELS, EXPENSE_STATUS_TONES, formatApiError, formatDate, formatMoney } from "../expense-ui";
import { BudgetMeter } from "./BudgetMeter";
import { Field } from "./detail-parts";
import { useLoad } from "./use-load";

/**
 * Karta budżetu: plan, wykonanie, kwota w akceptacji i to, co zostało, oraz lista wydatków z okresu
 * (wliczone i czekające na akceptację). Kliknięcie wydatku otwiera jego kartę.
 */
export function BudgetDetailDialog({
  client,
  budgetId,
  onClose,
  onChanged,
  onEdit,
  onOpenExpense,
}: {
  client: FynraFinanceClient;
  budgetId: string;
  onClose: () => void;
  onChanged: () => void;
  onEdit: (budget: Budget) => void;
  onOpenExpense: (expenseId: string) => void;
}) {
  const toast = useToast();
  const [working, setWorking] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const loaded = useLoad(
    useCallback(() => client.budgets.get(budgetId), [client, budgetId]),
    budgetId,
    "Nie udało się wczytać budżetu.",
  );
  const budget = loaded.value;

  const handleDelete = async () => {
    if (!budget) return;
    setWorking(true);
    setActionError(null);
    try {
      await client.budgets.delete(budget.id);
      toast.toast({ tone: "success", title: "Budżet usunięty." });
      onChanged();
      onClose();
    } catch (failure) {
      setActionError(formatApiError(failure, "Nie udało się usunąć budżetu."));
    } finally {
      setWorking(false);
    }
  };

  const title = budget ? (budget.categoryName ?? "Wszystkie wydatki") : "Budżet";
  const remaining = budget ? budget.amount - budget.spentAmount : 0;
  const level = budget ? budgetLevel(budget.usedPercent) : "ok";

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !working) onClose();
        }}
        title={title}
        description={budget ? `${budget.unitName ?? "Jednostka"} · ${budget.periodLabel}` : undefined}
        className="max-w-2xl"
        footer={
          budget && (budget.canDelete || budget.canEdit) ? (
            <div className="flex flex-wrap justify-end gap-2">
              {budget.canDelete ? (
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Trash2 aria-hidden />}
                  disabled={working}
                  onClick={() => setConfirmDelete(true)}
                >
                  Usuń
                </Button>
              ) : null}
              {budget.canEdit ? (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Pencil aria-hidden />}
                  disabled={working}
                  onClick={() => onEdit(budget)}
                >
                  Zmień kwotę
                </Button>
              ) : null}
            </div>
          ) : (
            <Button variant="ghost" size="sm" onClick={onClose}>
              Zamknij
            </Button>
          )
        }
      >
        {loaded.error ? <Banner tone="danger" message={loaded.error} /> : null}
        {!budget && !loaded.error ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <Skeleton className="h-16" />
            <Skeleton className="h-32" />
          </div>
        ) : null}
        {budget ? (
          <div className="flex flex-col gap-5">
            {actionError ? <Banner tone="danger" message={actionError} /> : null}
            {budget.missingRateCount > 0 ? (
              <Banner
                tone="warning"
                message={`${expensesCountLabel(budget.missingRateCount)} w walucie obcej nie ma jeszcze kursu, więc ich kwoty nie są wliczone. Księgowość ustawi kurs w karcie wydatku.`}
              />
            ) : null}

            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="flex flex-col">
                  <span className="text-3xl font-semibold text-text-primary tabular-nums">
                    {formatMoney(budget.spentAmount)}
                  </span>
                  <span className="text-sm text-text-secondary">z {formatMoney(budget.amount)} netto</span>
                </div>
                <Badge tone={level === "ok" ? "neutral" : BUDGET_LEVEL_TONES[level]}>
                  {budget.usedPercent}% wykorzystane
                </Badge>
              </div>
              <BudgetMeter
                spent={budget.spentAmount}
                pending={budget.pendingAmount}
                amount={budget.amount}
                label={`Wykonanie budżetu ${title}, ${budget.periodLabel}`}
              />
            </div>

            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
              <Field label="Plan">{formatMoney(budget.amount)}</Field>
              <Field label="Wykonanie">{formatMoney(budget.spentAmount)}</Field>
              <Field label="W akceptacji">{formatMoney(budget.pendingAmount)}</Field>
              <Field label={remaining >= 0 ? "Zostało" : "Przekroczenie"}>{formatMoney(Math.abs(remaining))}</Field>
            </dl>
            {budget.note ? <p className="text-sm whitespace-pre-line text-text-primary">{budget.note}</p> : null}
            <p className="text-xs text-text-tertiary">
              Od {formatDate(budget.periodStart)} do {formatDate(budget.periodEnd)}
              {budget.createdByName ? ` · ustawiony przez: ${budget.createdByName}` : ""}. Liczą się wydatki jednostki i
              jej zespołów {budget.categoryName ? `w kategorii „${budget.categoryName}”` : "ze wszystkich kategorii"}.
            </p>

            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold text-text-primary">Wydatki w okresie</h3>
              {budget.expenses.length === 0 ? (
                <p className="text-sm text-text-secondary">Nie ma jeszcze zaakceptowanych ani złożonych wydatków.</p>
              ) : (
                <ul className="-mx-2 flex flex-col">
                  {budget.expenses.map((expense) => (
                    <li key={expense.id}>
                      <BudgetExpenseRow expense={expense} onOpen={onOpenExpense} />
                    </li>
                  ))}
                </ul>
              )}
              {budget.expensesTruncated ? (
                <p className="text-xs text-text-tertiary">Lista pokazuje 500 najnowszych wydatków.</p>
              ) : null}
            </section>
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Usunąć budżet?"
        description="Budżet i jego ostrzeżenia znikną, także ze skrzynek osób, które je dostały. Wydatki zostają bez zmian."
        confirmLabel="Usuń budżet"
        danger
        onConfirm={() => {
          setConfirmDelete(false);
          void handleDelete();
        }}
      />
    </>
  );
}

function BudgetExpenseRow({ expense, onOpen }: { expense: BudgetExpense; onOpen: (expenseId: string) => void }) {
  const details = [expense.authorName, expense.categoryName, expense.unitName, formatDate(expense.documentDate)].filter(
    (part): part is string => Boolean(part) && part !== "—",
  );
  return (
    <button
      type="button"
      onClick={() => onOpen(expense.id)}
      className="mr-row mr-press flex w-full items-start justify-between gap-3 px-2 py-2 text-left outline-none hover:bg-row-hover focus-visible:bg-row-hover"
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-sm font-medium text-text-primary">
          {expense.merchantName ?? "Bez kontrahenta"}
        </span>
        <span className="truncate text-xs text-text-secondary">{details.join(" · ")}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <span className="text-sm text-text-primary tabular-nums">
          {expense.netAmountPln === null ? "Brak kursu" : formatMoney(expense.netAmountPln)}
        </span>
        <Badge tone={EXPENSE_STATUS_TONES[expense.status]}>{EXPENSE_STATUS_LABELS[expense.status]}</Badge>
      </span>
    </button>
  );
}
