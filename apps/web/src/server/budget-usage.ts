import "server-only";
import type { BudgetPeriod } from "@fynrafinance/contracts";
import type { Tx } from "@fynrafinance/db";
import { periodEndExclusive } from "./budget-periods";
import { expandUnitSubtree } from "./core-directory";

export interface BudgetSpec {
  readonly id: string;
  readonly unitId: string;
  readonly categoryId: string | null;
  readonly period: BudgetPeriod;
  /** Pierwszy dzień okresu `RRRR-MM-DD`. */
  readonly periodStart: string;
}

/** Wykonanie budżetu w groszach netto PLN. */
export interface BudgetUsage {
  /** Wydatki zaakceptowane i rozliczone. */
  readonly spentAmount: number;
  /** Wydatki czekające na akceptację. */
  readonly pendingAmount: number;
  /** Wydatki w walucie obcej bez kursu (niewliczone kwotą). */
  readonly missingRateCount: number;
}

export type UnitTree = readonly { readonly id: string; readonly parentId: string | null }[];

interface AggregateRow {
  readonly unitId: string;
  readonly categoryId: string | null;
  readonly month: string;
  readonly status: string;
  readonly netPln: bigint | number;
  readonly missing: number;
}

export const EMPTY_USAGE: BudgetUsage = { spentAmount: 0, pendingAmount: 0, missingRateCount: 0 };

/**
 * Liczy wykonanie budżetów jednym zapytaniem: sumy netto PLN wydatków złożonych, zaakceptowanych
 * i rozliczonych według jednostki, kategorii, miesiąca daty dokumentu i stanu. Budżet obejmuje
 * poddrzewo swojej jednostki, a budżet bez kategorii wszystkie kategorie.
 */
export async function computeBudgetUsage(
  tx: Tx,
  budgets: readonly BudgetSpec[],
  units: UnitTree,
): Promise<Map<string, BudgetUsage>> {
  const result = new Map<string, BudgetUsage>();
  if (budgets.length === 0) return result;

  const subtrees = new Map<string, ReadonlySet<string>>();
  const allUnits = new Set<string>();
  let from = budgets[0]!.periodStart;
  let to = periodEndExclusive(budgets[0]!.period, budgets[0]!.periodStart);
  for (const budget of budgets) {
    const subtree = new Set(expandUnitSubtree(budget.unitId, units));
    subtrees.set(budget.id, subtree);
    for (const unitId of subtree) allUnits.add(unitId);
    const end = periodEndExclusive(budget.period, budget.periodStart);
    if (budget.periodStart < from) from = budget.periodStart;
    if (end > to) to = end;
  }

  const rows = await tx.$queryRaw<AggregateRow[]>`
    SELECT e.unit_id::text AS "unitId",
           e.category_id::text AS "categoryId",
           to_char(date_trunc('month', e.document_date), 'YYYY-MM-DD') AS "month",
           e.status::text AS "status",
           COALESCE(SUM(l.net_amount_pln), 0)::bigint AS "netPln",
           (COUNT(DISTINCT e.id) FILTER (WHERE l.net_amount_pln IS NULL))::int AS "missing"
      FROM "public"."expenses" e
      JOIN "public"."expense_lines" l ON l.organization_id = e.organization_id AND l.expense_id = e.id
     WHERE e.status IN ('SUBMITTED', 'APPROVED', 'SETTLED')
       AND e.unit_id = ANY(${[...allUnits]}::uuid[])
       AND e.document_date >= ${from}::date
       AND e.document_date < ${to}::date
     GROUP BY 1, 2, 3, 4`;

  for (const budget of budgets) {
    const subtree = subtrees.get(budget.id)!;
    const end = periodEndExclusive(budget.period, budget.periodStart);
    let spentAmount = 0;
    let pendingAmount = 0;
    let missingRateCount = 0;
    for (const row of rows) {
      if (!subtree.has(row.unitId)) continue;
      if (budget.categoryId !== null && row.categoryId !== budget.categoryId) continue;
      if (row.month < budget.periodStart || row.month >= end) continue;
      const net = Number(row.netPln);
      if (row.status === "SUBMITTED") pendingAmount += net;
      else spentAmount += net;
      missingRateCount += Number(row.missing);
    }
    result.set(budget.id, { spentAmount, pendingAmount, missingRateCount });
  }
  return result;
}
