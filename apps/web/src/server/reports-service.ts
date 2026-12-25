import "server-only";
import type {
  BudgetPeriod,
  ReportCategoryRow,
  ReportMonthRow,
  ReportSummary,
  ReportTotals,
  ReportUnitRow,
} from "@fynrafinance/contracts";
import { withUser, type Tx } from "@fynrafinance/db";
import type { Caller } from "./auth";
import { tryGetOrganizationUnitNames } from "./core-directory";
import { csvAmount, csvDocument, csvText, csvValue } from "./csv";
import { getDb } from "./db";
import { buildAttachmentContentDisposition } from "./document-helpers";
import { openReport, type ReportRequest } from "./report-request";
import { layoutUnitTree, unitWithAncestors } from "./unit-tree";

/** Jedna zsumowana grupa: jednostka, kategoria, miesiąc i rodzaj kwoty. */
interface ReportAggregate {
  readonly kind: "INCOME" | "COST" | "PENDING_COST";
  readonly unitId: string | null;
  readonly categoryId: string | null;
  /** `RRRR-MM`. */
  readonly month: string;
  /** Netto PLN w groszach. */
  readonly amount: number;
  readonly missingRateCount: number;
}

interface ReportData {
  readonly request: ReportRequest;
  readonly aggregates: readonly ReportAggregate[];
  readonly unitNames: ReadonlyMap<string, string>;
  readonly costCategoryNames: ReadonlyMap<string, string>;
  readonly incomeCategoryNames: ReadonlyMap<string, string>;
  /** Czy za okres są koszty pracy z HiraHR, których ten raport nie liczy (ADR-0128). */
  readonly laborCostsExcluded: boolean;
}

function emptyTotals(): { -readonly [K in keyof ReportTotals]: number } {
  return { incomeAmount: 0, costAmount: 0, pendingCostAmount: 0, resultAmount: 0, missingRateCount: 0 };
}

function addAggregate(totals: ReturnType<typeof emptyTotals>, row: ReportAggregate): void {
  if (row.kind === "INCOME") totals.incomeAmount += row.amount;
  else if (row.kind === "COST") totals.costAmount += row.amount;
  else totals.pendingCostAmount += row.amount;
  totals.resultAmount = totals.incomeAmount - totals.costAmount;
  totals.missingRateCount += row.missingRateCount;
}

interface ExpenseAggregateRow {
  readonly unitId: string | null;
  readonly categoryId: string | null;
  readonly month: string;
  readonly status: string;
  readonly netPln: bigint | number;
  readonly missing: number;
}

interface IncomeAggregateRow {
  readonly unitId: string;
  readonly categoryId: string;
  readonly month: string;
  readonly netPln: bigint | number;
  readonly missing: number;
}

/**
 * Sumy netto PLN wydatków (złożonych, zaakceptowanych i rozliczonych) i przychodów według jednostki,
 * kategorii i miesiąca daty dokumentu: po jednym zapytaniu SQL dla wydatków i przychodów.
 */
async function loadReportAggregates(
  tx: Tx,
  from: string,
  toExclusive: string,
  unitIds: readonly string[] | null,
): Promise<ReportAggregate[]> {
  const allUnits = unitIds === null;
  const ids = [...(unitIds ?? [])];
  const expenseRows = await tx.$queryRaw<ExpenseAggregateRow[]>`
    SELECT e.unit_id::text AS "unitId",
           e.category_id::text AS "categoryId",
           to_char(e.document_date, 'YYYY-MM') AS "month",
           e.status::text AS "status",
           COALESCE(SUM(l.net_amount_pln), 0)::bigint AS "netPln",
           (COUNT(DISTINCT e.id) FILTER (WHERE l.net_amount_pln IS NULL))::int AS "missing"
      FROM "public"."expenses" e
      JOIN "public"."expense_lines" l ON l.organization_id = e.organization_id AND l.expense_id = e.id
     WHERE e.status IN ('SUBMITTED', 'APPROVED', 'SETTLED')
       AND e.document_date >= ${from}::date
       AND e.document_date < ${toExclusive}::date
       AND (${allUnits}::boolean OR e.unit_id = ANY(${ids}::uuid[]))
     GROUP BY 1, 2, 3, 4`;
  const incomeRows = await tx.$queryRaw<IncomeAggregateRow[]>`
    SELECT i.unit_id::text AS "unitId",
           i.category_id::text AS "categoryId",
           to_char(i.document_date, 'YYYY-MM') AS "month",
           COALESCE(SUM(l.net_amount_pln), 0)::bigint AS "netPln",
           (COUNT(DISTINCT i.id) FILTER (WHERE l.net_amount_pln IS NULL))::int AS "missing"
      FROM "public"."incomes" i
      JOIN "public"."income_lines" l ON l.organization_id = i.organization_id AND l.income_id = i.id
     WHERE i.document_date >= ${from}::date
       AND i.document_date < ${toExclusive}::date
       AND (${allUnits}::boolean OR i.unit_id = ANY(${ids}::uuid[]))
     GROUP BY 1, 2, 3`;

  const aggregates: ReportAggregate[] = [];
  for (const row of expenseRows) {
    aggregates.push({
      kind: row.status === "SUBMITTED" ? "PENDING_COST" : "COST",
      unitId: row.unitId,
      categoryId: row.categoryId,
      month: row.month,
      amount: Number(row.netPln),
      missingRateCount: Number(row.missing),
    });
  }
  for (const row of incomeRows) {
    aggregates.push({
      kind: "INCOME",
      unitId: row.unitId,
      categoryId: row.categoryId,
      month: row.month,
      amount: Number(row.netPln),
      missingRateCount: Number(row.missing),
    });
  }
  return aggregates;
}

async function loadReportData(caller: Caller, searchParams: URLSearchParams): Promise<ReportData> {
  const request = await openReport(caller, searchParams);
  const unitNames = await tryGetOrganizationUnitNames(caller);
  return withUser(getDb(), caller, async (tx) => {
    const [aggregates, costCategories, incomeCategories, laborCostMonths] = await Promise.all([
      loadReportAggregates(tx, request.periodStart, request.endExclusive, request.filter.unitIds),
      tx.expenseCategory.findMany({ select: { id: true, name: true } }),
      tx.incomeCategory.findMany({ select: { id: true, name: true } }),
      tx.laborCostMonth.count({ where: { month: { in: [...request.months] } } }),
    ]);
    return {
      request,
      aggregates,
      unitNames,
      costCategoryNames: new Map(costCategories.map((category) => [category.id, category.name])),
      incomeCategoryNames: new Map(incomeCategories.map((category) => [category.id, category.name])),
      laborCostsExcluded: laborCostMonths > 0,
    };
  });
}

/** Jednostki raportu w kolejności drzewa z sumami własnymi i z poddrzewem. */
function buildUnitRows(data: ReportData): ReportUnitRow[] {
  const { units } = data.request.snapshot;
  const shown = new Set<string>(data.request.filter.visibleUnitIds);
  let hasNoUnit = false;
  for (const row of data.aggregates) {
    if (row.unitId === null) hasNoUnit = true;
    else shown.add(row.unitId);
  }

  const own = new Map<string, ReturnType<typeof emptyTotals>>();
  const total = new Map<string, ReturnType<typeof emptyTotals>>();
  const noUnit = emptyTotals();
  for (const unitId of shown) {
    own.set(unitId, emptyTotals());
    total.set(unitId, emptyTotals());
  }
  for (const row of data.aggregates) {
    if (row.unitId === null) {
      addAggregate(noUnit, row);
      continue;
    }
    addAggregate(own.get(row.unitId)!, row);
    for (const unitId of unitWithAncestors(units, row.unitId)) {
      const bucket = total.get(unitId);
      if (bucket) addAggregate(bucket, row);
    }
  }

  const rows: ReportUnitRow[] = layoutUnitTree(units, shown, data.unitNames).map((unit) => ({
    ...unit,
    own: own.get(unit.unitId)!,
    total: total.get(unit.unitId)!,
  }));
  if (hasNoUnit) {
    rows.push({ unitId: null, unitName: null, parentId: null, depth: 0, own: noUnit, total: { ...noUnit } });
  }
  return rows;
}

function buildCategoryRows(
  data: ReportData,
  kind: ReportAggregate["kind"],
  names: ReadonlyMap<string, string>,
): ReportCategoryRow[] {
  const byCategory = new Map<string | null, { amount: number; missingRateCount: number }>();
  for (const row of data.aggregates) {
    if (row.kind !== kind) continue;
    const bucket = byCategory.get(row.categoryId) ?? { amount: 0, missingRateCount: 0 };
    bucket.amount += row.amount;
    bucket.missingRateCount += row.missingRateCount;
    byCategory.set(row.categoryId, bucket);
  }
  return [...byCategory.entries()]
    .map(([categoryId, bucket]) => ({
      categoryId,
      categoryName: categoryId ? (names.get(categoryId) ?? null) : null,
      amount: bucket.amount,
      missingRateCount: bucket.missingRateCount,
    }))
    .sort((a, b) => b.amount - a.amount || (a.categoryName ?? "￿").localeCompare(b.categoryName ?? "￿", "pl"));
}

function toSummary(data: ReportData): ReportSummary {
  const { request } = data;
  const totals = emptyTotals();
  const months = new Map(request.months.map((month) => [month, emptyTotals()]));
  for (const row of data.aggregates) {
    addAggregate(totals, row);
    const bucket = months.get(row.month);
    if (bucket) addAggregate(bucket, row);
  }
  const monthRows: ReportMonthRow[] = [...months.entries()].map(([month, values]) => ({ month, ...values }));
  return {
    period: request.period,
    periodStart: request.periodStart,
    periodEnd: request.periodEnd,
    unitId: request.unitId,
    totals,
    units: buildUnitRows(data),
    costCategories: buildCategoryRows(data, "COST", data.costCategoryNames),
    incomeCategories: buildCategoryRows(data, "INCOME", data.incomeCategoryNames),
    months: monthRows,
    laborCostsExcluded: data.laborCostsExcluded,
  };
}

/** `GET /reports/summary`: przychody, koszty i wynik według jednostek, kategorii i miesięcy. */
export async function getReportSummary(caller: Caller, searchParams: URLSearchParams): Promise<ReportSummary> {
  return toSummary(await loadReportData(caller, searchParams));
}

const KIND_LABELS: Readonly<Record<ReportAggregate["kind"], string>> = {
  INCOME: "Przychód",
  COST: "Koszt",
  PENDING_COST: "Koszt w akceptacji",
};

function reportFileName(period: BudgetPeriod, periodStart: string): string {
  const year = periodStart.slice(0, 4);
  if (period === "YEAR") return `fynrafinance-raport-${year}.csv`;
  if (period === "QUARTER") return `fynrafinance-raport-${year}-q${(Number(periodStart.slice(5, 7)) + 2) / 3}.csv`;
  return `fynrafinance-raport-${periodStart.slice(0, 7)}.csv`;
}

/**
 * `GET /reports/summary.csv`: te same sumy w jednym płaskim pliku CSV (rodzaj, jednostka, kategoria,
 * miesiąc, netto PLN), gotowym do tabeli przestawnej w Excelu.
 */
export async function getReportSummaryCsv(caller: Caller, searchParams: URLSearchParams): Promise<Response> {
  const data = await loadReportData(caller, searchParams);
  const unitName = (unitId: string | null) => (unitId ? (data.unitNames.get(unitId) ?? unitId) : "Bez jednostki");
  const categoryName = (row: ReportAggregate) => {
    if (!row.categoryId) return "Bez kategorii";
    const names = row.kind === "INCOME" ? data.incomeCategoryNames : data.costCategoryNames;
    return names.get(row.categoryId) ?? row.categoryId;
  };
  const kindOrder: ReportAggregate["kind"][] = ["INCOME", "COST", "PENDING_COST"];
  const rows = [...data.aggregates]
    .map((row) => ({ row, unit: unitName(row.unitId), category: categoryName(row) }))
    .sort(
      (a, b) =>
        kindOrder.indexOf(a.row.kind) - kindOrder.indexOf(b.row.kind) ||
        a.unit.localeCompare(b.unit, "pl") ||
        a.category.localeCompare(b.category, "pl") ||
        a.row.month.localeCompare(b.row.month),
    )
    .map(({ row, unit, category }) => [
      csvValue(KIND_LABELS[row.kind]),
      csvText(unit),
      csvText(category),
      csvValue(row.month),
      csvAmount(row.amount),
      csvValue(row.missingRateCount),
    ]);
  const body = csvDocument(["Rodzaj", "Jednostka", "Kategoria", "Miesiąc", "Netto PLN", "Pozycje bez kursu"], rows);
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": buildAttachmentContentDisposition(
        reportFileName(data.request.period, data.request.periodStart),
      ),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
