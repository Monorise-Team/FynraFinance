"use client";

import type { ExpenseListItem } from "@fynrafinance/client";
import { Badge, Banner, Button, Skeleton, cn } from "@monorise-team/ui";
import { Paperclip } from "lucide-react";
import type { ReactNode } from "react";
import { expenseStatusBadge, formatDate, formatMoney } from "../expense-ui";

/**
 * Lista wydatków: kontrahent, kategoria i jednostka, data dokumentu, kwota brutto i stan.
 * Kliknięcie wiersza otwiera kartę wydatku. `showAuthor` pokazuje osobę (widok „Wydatki”).
 */
export function ExpenseList({
  items,
  error,
  hasMore,
  loadingMore,
  showAuthor,
  empty,
  onOpen,
  onLoadMore,
}: {
  items: readonly ExpenseListItem[] | null;
  error: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  showAuthor: boolean;
  empty: ReactNode;
  onOpen: (expenseId: string) => void;
  onLoadMore: () => void;
}) {
  if (error && (!items || items.length === 0)) {
    return <Banner tone="danger" message={error} />;
  }
  if (!items) {
    return (
      <div className="flex flex-col gap-2" aria-busy="true" aria-label="Wczytywanie wydatków">
        <Skeleton className="h-14" />
        <Skeleton className="h-14" />
        <Skeleton className="h-14" />
      </div>
    );
  }
  if (items.length === 0) {
    return <>{empty}</>;
  }

  return (
    <div className="flex flex-col gap-3">
      {error ? <Banner tone="danger" message={error} /> : null}
      <ul className="-mx-2 flex flex-col">
        {items.map((expense) => (
          <li key={expense.id}>
            <ExpenseRow expense={expense} showAuthor={showAuthor} onOpen={onOpen} />
          </li>
        ))}
      </ul>
      {hasMore ? (
        <div className="flex justify-center">
          <Button variant="secondary" size="sm" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? "Wczytywanie…" : "Pokaż więcej"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function ExpenseRow({
  expense,
  showAuthor,
  onOpen,
}: {
  expense: ExpenseListItem;
  showAuthor: boolean;
  onOpen: (expenseId: string) => void;
}) {
  const title = expense.merchantName ?? "Bez kontrahenta";
  const status = expenseStatusBadge(expense);
  const details = [
    showAuthor ? expense.authorName : null,
    // Faktury za Monorise mają tego samego sprzedawcę, więc odróżnia je numer
    expense.source === "MONORISE" ? expense.documentNumber : null,
    expense.correction ? "Korekta" : null,
    expense.categoryName,
    expense.unitName,
    formatDate(expense.documentDate),
  ].filter((part): part is string => Boolean(part) && part !== "—");
  const showPln = expense.currency !== "PLN" && expense.grossAmountPln !== null;

  return (
    <button
      type="button"
      onClick={() => onOpen(expense.id)}
      className="mr-row mr-press flex w-full items-start justify-between gap-3 px-2 py-2.5 text-left outline-none hover:bg-row-hover focus-visible:bg-row-hover"
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "truncate text-sm font-medium",
              expense.merchantName ? "text-text-primary" : "text-text-tertiary",
            )}
          >
            {title}
          </span>
          {expense.documentsCount > 0 ? (
            <Paperclip className="size-3.5 shrink-0 text-text-tertiary" aria-label="Z dokumentem" />
          ) : null}
        </span>
        <span className="truncate text-xs text-text-secondary">{details.join(" · ") || "Szkic bez danych"}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <span className="text-sm font-medium text-text-primary tabular-nums">
          {formatMoney(expense.grossAmount, expense.currency)}
        </span>
        {showPln ? (
          <span className="text-xs text-text-tertiary tabular-nums">{formatMoney(expense.grossAmountPln)}</span>
        ) : null}
        <span className="flex flex-col items-end gap-1 sm:flex-row sm:justify-end">
          {expense.possibleDuplicate ? <Badge tone="warning">Możliwy duplikat</Badge> : null}
          <Badge tone={status.tone}>{status.label}</Badge>
        </span>
      </span>
    </button>
  );
}
