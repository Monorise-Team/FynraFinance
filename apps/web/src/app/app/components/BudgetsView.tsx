"use client";

import {
  BUDGET_PERIODS,
  type Budget,
  type BudgetPeriod,
  type Capabilities,
  type FynraFinanceClient,
  type Unit,
} from "@fynrafinance/client";
import { Badge, Banner, Button, Card, EmptyState, Select, Skeleton } from "@monorise-team/ui";
import { AlertTriangle, PiggyBank, Plus } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { canSeeBudgets } from "../app-views";
import {
  BUDGET_LEVEL_TONES,
  BUDGET_PERIOD_FILTER_LABELS,
  budgetLevel,
  currentYearInPoland,
  expensesCountLabel,
} from "../budget-ui";
import { formatMoney, orderUnitsAsTree } from "../expense-ui";
import { BudgetMeter } from "./BudgetMeter";
import { useLoad } from "./use-load";

const PERIOD_ORDER: Record<BudgetPeriod, number> = { YEAR: 0, QUARTER: 1, MONTH: 2 };

/** Lata do wyboru: dwa wstecz i dwa do przodu od bieżącego (plus wybrany, gdy jest dalej). */
function yearOptions(selected: number): number[] {
  const current = currentYearInPoland();
  const years = new Set<number>([selected]);
  for (let year = current - 2; year <= current + 2; year += 1) years.add(year);
  return [...years].sort((a, b) => a - b);
}

/**
 * Widok „Budżety”: budżety wybranego roku pogrupowane według jednostek, z paskiem wykonania
 * (zaakceptowane i rozliczone) i częścią w akceptacji. Przy 80% pasek robi się żółty, przy 100% czerwony.
 */
export function BudgetsView({
  client,
  capabilities,
  units,
  version,
  year,
  onYearChange,
  onAdd,
  onOpen,
}: {
  client: FynraFinanceClient;
  capabilities: Capabilities;
  units: readonly Unit[];
  version: number;
  year: number;
  onYearChange: (year: number) => void;
  onAdd: () => void;
  onOpen: (budgetId: string) => void;
}) {
  const [period, setPeriod] = useState<BudgetPeriod | "">("");
  const [unitId, setUnitId] = useState("");
  const allowed = canSeeBudgets(capabilities);
  const canAdd = capabilities.manageBudgets;
  const orderedUnits = useMemo(() => orderUnitsAsTree(units), [units]);

  const loaded = useLoad(
    useCallback(
      () =>
        allowed
          ? client.budgets.list({ year, ...(period ? { period } : {}), ...(unitId ? { unitId } : {}) })
          : Promise.resolve([] as Budget[]),
      [client, allowed, year, period, unitId],
    ),
    `${year}#${period}#${unitId}#${version}`,
    "Nie udało się wczytać budżetów.",
  );

  const groups = useMemo(() => {
    const budgets = loaded.value ?? [];
    const byUnit = new Map<string, Budget[]>();
    for (const budget of budgets) {
      const list = byUnit.get(budget.unitId) ?? [];
      list.push(budget);
      byUnit.set(budget.unitId, list);
    }
    const sortBudgets = (list: Budget[]) =>
      [...list].sort(
        (a, b) =>
          (a.categoryName ?? "").localeCompare(b.categoryName ?? "", "pl") ||
          PERIOD_ORDER[a.period] - PERIOD_ORDER[b.period] ||
          a.periodStart.localeCompare(b.periodStart),
      );
    const result: { unitId: string; unitName: string; depth: number; budgets: Budget[] }[] = [];
    for (const { unit, depth } of orderedUnits) {
      const list = byUnit.get(unit.id);
      if (!list) continue;
      result.push({ unitId: unit.id, unitName: unit.name, depth, budgets: sortBudgets(list) });
      byUnit.delete(unit.id);
    }
    // Jednostki spoza katalogu (np. usunięte w Core) na końcu.
    for (const [id, list] of byUnit) {
      result.push({ unitId: id, unitName: list[0]?.unitName ?? "Jednostka", depth: 0, budgets: sortBudgets(list) });
    }
    return result;
  }, [loaded.value, orderedUnits]);

  const budgets = loaded.value ?? [];
  const overCount = budgets.filter((budget) => budget.usedPercent >= 100).length;
  const warningCount = budgets.filter((budget) => budget.usedPercent >= 80 && budget.usedPercent < 100).length;

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-text-primary">Budżety</h1>
        <p className="text-sm text-text-secondary">
          Plan i wykonanie kosztów jednostek, netto w złotych. Budżet oddziału liczy też wydatki jego zespołów.
        </p>
      </div>
      {allowed && canAdd ? (
        <Button variant="primary" size="sm" icon={<Plus aria-hidden />} onClick={onAdd}>
          Ustaw budżet
        </Button>
      ) : null}
    </div>
  );

  if (!allowed) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <Card surface="middle" className="p-6">
          <EmptyState
            icon={<PiggyBank aria-hidden />}
            title="Nie masz dostępu do budżetów"
            description="Budżety widzą kierownicy jednostek i księgowość. Dostęp włącza Owner firmy."
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {header}
      <Card surface="middle" className="flex flex-col gap-4 p-5">
        <div className="grid gap-3 sm:grid-cols-3">
          <Select label="Rok" value={String(year)} onChange={(event) => onYearChange(Number(event.target.value))}>
            {yearOptions(year).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </Select>
          <Select label="Okres" value={period} onChange={(event) => setPeriod(event.target.value as BudgetPeriod | "")}>
            <option value="">Wszystkie</option>
            {BUDGET_PERIODS.map((value) => (
              <option key={value} value={value}>
                {BUDGET_PERIOD_FILTER_LABELS[value]}
              </option>
            ))}
          </Select>
          <Select label="Jednostka" value={unitId} onChange={(event) => setUnitId(event.target.value)}>
            <option value="">Wszystkie</option>
            {orderedUnits.map(({ unit, depth }) => (
              <option key={unit.id} value={unit.id}>
                {`${"  ".repeat(depth)}${unit.name}`}
              </option>
            ))}
          </Select>
        </div>

        {overCount > 0 || warningCount > 0 ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-text-secondary">
            <AlertTriangle className="size-4 text-warning" aria-hidden />
            {[
              overCount > 0 ? `Przekroczone: ${overCount}` : null,
              warningCount > 0 ? `Powyżej 80%: ${warningCount}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        ) : null}

        {loaded.error ? <Banner tone="danger" message={loaded.error} /> : null}
        {!loaded.value && !loaded.error ? (
          <div className="flex flex-col gap-2" aria-busy="true" aria-label="Wczytywanie budżetów">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        ) : null}
        {loaded.value && budgets.length === 0 ? (
          <EmptyState
            icon={<PiggyBank aria-hidden />}
            title={`Brak budżetów na ${year}`}
            description={
              period || unitId
                ? "Żaden budżet nie pasuje do filtrów. Zmień okres albo jednostkę."
                : canAdd
                  ? "Ustaw budżet jednostki na miesiąc, kwartał albo rok, np. 12 000 zł na materiały w I kwartale."
                  : "Gdy księgowość ustawi budżety Twoich jednostek, zobaczysz tu plan i wykonanie."
            }
            action={
              canAdd && !period && !unitId ? (
                <Button variant="primary" size="sm" icon={<Plus aria-hidden />} onClick={onAdd}>
                  Ustaw budżet
                </Button>
              ) : undefined
            }
          />
        ) : null}

        {groups.map((group) => (
          <section key={group.unitId} className="flex flex-col gap-1" aria-label={`Budżety: ${group.unitName}`}>
            <h2 className="text-sm font-semibold text-text-primary" style={{ paddingLeft: `${group.depth * 0.75}rem` }}>
              {group.unitName}
            </h2>
            <ul className="-mx-2 flex flex-col">
              {group.budgets.map((budget) => (
                <li key={budget.id}>
                  <BudgetRow budget={budget} onOpen={onOpen} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </Card>
    </div>
  );
}

function BudgetRow({ budget, onOpen }: { budget: Budget; onOpen: (budgetId: string) => void }) {
  const level = budgetLevel(budget.usedPercent);
  const title = budget.categoryName ?? "Wszystkie wydatki";
  const extra = [
    budget.pendingAmount > 0 ? `w akceptacji ${formatMoney(budget.pendingAmount)}` : null,
    budget.missingRateCount > 0 ? `${expensesCountLabel(budget.missingRateCount)} bez kursu` : null,
  ].filter(Boolean);
  return (
    <button
      type="button"
      onClick={() => onOpen(budget.id)}
      className="mr-row mr-press flex w-full flex-col gap-1.5 px-2 py-2.5 text-left outline-none hover:bg-row-hover focus-visible:bg-row-hover"
    >
      <span className="flex w-full items-start justify-between gap-3">
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium text-text-primary">{title}</span>
          <span className="text-xs text-text-secondary">{budget.periodLabel}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2 text-sm tabular-nums">
          <span className="text-text-primary">
            {formatMoney(budget.spentAmount)} <span className="text-text-tertiary">z {formatMoney(budget.amount)}</span>
          </span>
          <Badge tone={level === "ok" ? "neutral" : BUDGET_LEVEL_TONES[level]}>{budget.usedPercent}%</Badge>
        </span>
      </span>
      <BudgetMeter
        spent={budget.spentAmount}
        pending={budget.pendingAmount}
        amount={budget.amount}
        label={`Wykonanie budżetu ${title}, ${budget.periodLabel}`}
      />
      {extra.length > 0 ? (
        <span className={budget.missingRateCount > 0 ? "text-xs text-warning" : "text-xs text-text-tertiary"}>
          {extra.join(" · ")}
        </span>
      ) : null}
    </button>
  );
}
