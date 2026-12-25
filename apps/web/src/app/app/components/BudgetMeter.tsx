"use client";

import { cn } from "@monorise-team/ui";
import { BUDGET_LEVEL_FILL, budgetLevel, percentOf } from "../budget-ui";
import { formatMoney } from "../expense-ui";

/**
 * Pasek wykonania budżetu: pełny kolor to wydatki zaakceptowane i rozliczone, jaśniejszy dalszy odcinek
 * to wydatki w akceptacji (albo, w karcie wydatku, ten wydatek). Kolor zmienia się przy 80% i 100%.
 */
export function BudgetMeter({
  spent,
  pending,
  amount,
  label,
  className,
}: {
  spent: number;
  pending: number;
  amount: number;
  label: string;
  className?: string;
}) {
  const used = percentOf(spent, amount);
  const level = budgetLevel(used);
  // Korekty faktur za Monorise bywają ujemne (ADR-0127), a pasek nie ma ujemnej szerokości
  const spentWidth = Math.min(100, Math.max(0, (spent / amount) * 100));
  const pendingWidth = Math.min(100 - spentWidth, (pending / amount) * 100);
  const after = percentOf(spent + pending, amount);
  const afterLevel = budgetLevel(after);
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.min(used, 100)}
      aria-valuetext={`${formatMoney(spent)} z ${formatMoney(amount)} (${used}%)`}
      className={cn("flex h-2 w-full overflow-hidden rounded-full bg-progress-track", className)}
    >
      <div className={cn("h-full", BUDGET_LEVEL_FILL[level])} style={{ width: `${spentWidth}%` }} />
      {pendingWidth > 0 ? (
        <div className={cn("h-full opacity-40", BUDGET_LEVEL_FILL[afterLevel])} style={{ width: `${pendingWidth}%` }} />
      ) : null}
    </div>
  );
}
