"use client";

import type { ExpenseBudgetImpact, FynraFinanceClient } from "@fynrafinance/client";
import { Badge, Skeleton } from "@monorise-team/ui";
import { useCallback } from "react";
import { BUDGET_LEVEL_TONES, budgetLevel } from "../budget-ui";
import { formatMoney } from "../expense-ui";
import { BudgetMeter } from "./BudgetMeter";
import { useLoad } from "./use-load";

/**
 * Wpływ wydatku na budżety w jego karcie, np. „Materiały magazynowe, I kwartał 2027: 9 340 zł z 12 000 zł;
 * po akceptacji 9 840 zł (82%)”. Pokazuje tylko budżety, które osoba widzi; bez budżetów nic nie rysuje.
 */
export function BudgetImpactSection({
  client,
  expenseId,
  version,
}: {
  client: FynraFinanceClient;
  expenseId: string;
  version: string;
}) {
  const loaded = useLoad(
    useCallback(() => client.expenses.budgetImpact(expenseId), [client, expenseId]),
    `${expenseId}#${version}`,
    "Nie udało się wczytać budżetów.",
  );
  if (loaded.error) {
    return <p className="text-xs text-text-tertiary">{loaded.error}</p>;
  }
  if (!loaded.value) {
    return <Skeleton className="h-12" />;
  }
  if (loaded.value.length === 0) return null;

  const counted = loaded.value.every((impact) => impact.counted);
  return (
    <section className="flex flex-col gap-2" aria-label="Wpływ na budżety">
      <h3 className="text-sm font-semibold text-text-primary">{counted ? "Budżety" : "Wpływ na budżety"}</h3>
      <ul className="flex flex-col gap-3">
        {loaded.value.map((impact) => (
          <li key={impact.budgetId}>
            <ImpactRow impact={impact} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ImpactRow({ impact }: { impact: ExpenseBudgetImpact }) {
  const title = `${impact.categoryName ?? "Wszystkie wydatki"}, ${impact.periodLabel}`;
  const after = impact.afterApprovalPercent;
  const afterLevel = after === null ? "ok" : budgetLevel(after);
  const thisExpense = impact.counted ? 0 : (impact.expenseNetAmountPln ?? 0);

  let summary: string;
  if (impact.counted) {
    summary = `${formatMoney(impact.spentAmount)} z ${formatMoney(impact.amount)} (${impact.usedPercent}%), z tym wydatkiem`;
  } else if (impact.afterApprovalAmount === null) {
    summary = `${formatMoney(impact.spentAmount)} z ${formatMoney(impact.amount)}; wydatek nie ma jeszcze kursu waluty, więc nie da się policzyć jego wpływu`;
  } else {
    summary = `${formatMoney(impact.spentAmount)} z ${formatMoney(impact.amount)}; po akceptacji ${formatMoney(impact.afterApprovalAmount)} (${after}%)`;
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm text-text-primary">
          {title}
          {impact.unitName ? <span className="text-text-secondary"> · {impact.unitName}</span> : null}
        </span>
        {!impact.counted && after !== null && afterLevel !== "ok" ? (
          <Badge tone={BUDGET_LEVEL_TONES[afterLevel]}>
            {afterLevel === "over" ? `Po akceptacji ${after}%: przekroczony` : `Po akceptacji ${after}%`}
          </Badge>
        ) : null}
      </div>
      <BudgetMeter spent={impact.spentAmount} pending={thisExpense} amount={impact.amount} label={`Budżet ${title}`} />
      <span className="text-xs text-text-secondary tabular-nums">{summary}</span>
    </div>
  );
}
