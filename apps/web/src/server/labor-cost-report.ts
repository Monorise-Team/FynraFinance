import "server-only";
import type {
  LaborCostMonthRow,
  LaborCostProjectKind,
  LaborCostProjectRow,
  LaborCostReport,
  LaborCostTotals,
  LaborCostUnitRow,
} from "@fynrafinance/contracts";
import { withUser, type Tx } from "@fynrafinance/db";
import type { HirahrLaborCostProjectRow, HirahrLaborCostUnitRow } from "@monorise-team/events";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { tryGetOrganizationUnitNames } from "./core-directory";
import { getDb } from "./db";
import { canReadLaborCosts } from "./permissions";
import { openReport } from "./report-request";
import { layoutUnitTree, unitWithAncestors } from "./unit-tree";

/**
 * Raport kosztów pracy i rentowności projektów (K-19, ADR-0128): przychody i wydatki FynraFinance razem z sumami
 * z HiraHR. Tych samych pieniędzy nie liczy dwa razy: wydatki z kategorii „koszty pracy” pomija w miesiącach,
 * za które ma sumy z HiraHR.
 */

/** Zsumowane wpisy jednej jednostki i projektu w miesiącu, netto PLN w groszach. */
interface EntryAggregate {
  readonly kind: "INCOME" | "COST";
  readonly unitId: string | null;
  readonly projectId: string | null;
  readonly month: string;
  /** Wydatki z kategorii oznaczonej jako „koszty pracy”. */
  readonly laborCategory: boolean;
  readonly amount: number;
  readonly missingRateCount: number;
}

interface EntryAggregateRow extends Omit<EntryAggregate, "amount"> {
  readonly amount: bigint;
}

interface ReceivedMonth {
  readonly month: string;
  readonly amountMinor: number;
  readonly employeeCount: number;
  readonly missingCount: number;
  readonly receivedAt: Date;
  readonly units: readonly HirahrLaborCostUnitRow[];
  readonly projects: readonly HirahrLaborCostProjectRow[];
}

type MutableTotals = { -readonly [K in keyof LaborCostTotals]: LaborCostTotals[K] };

function emptyTotals(): MutableTotals {
  return {
    incomeAmount: 0,
    costAmount: 0,
    skippedCostAmount: 0,
    laborCostAmount: null,
    resultAmount: 0,
    missingRateCount: 0,
  };
}

function refreshResult(totals: MutableTotals): void {
  totals.resultAmount = totals.incomeAmount - totals.costAmount - (totals.laborCostAmount ?? 0);
}

function addEntry(totals: MutableTotals, entry: EntryAggregate, received: ReadonlySet<string>): void {
  if (entry.kind === "INCOME") totals.incomeAmount += entry.amount;
  else if (entry.laborCategory && received.has(entry.month)) totals.skippedCostAmount += entry.amount;
  else totals.costAmount += entry.amount;
  totals.missingRateCount += entry.missingRateCount;
  refreshResult(totals);
}

function addLaborCost(totals: MutableTotals, amountMinor: number): void {
  totals.laborCostAmount = (totals.laborCostAmount ?? 0) + amountMinor;
  refreshResult(totals);
}

async function loadEntries(
  tx: Tx,
  from: string,
  toExclusive: string,
  unitIds: readonly string[] | null,
): Promise<EntryAggregate[]> {
  const allUnits = unitIds === null;
  const ids = [...(unitIds ?? [])];
  const rows = await tx.$queryRaw<EntryAggregateRow[]>`
    SELECT 'COST' AS "kind",
           e.unit_id::text AS "unitId",
           e.project_id::text AS "projectId",
           to_char(e.document_date, 'YYYY-MM') AS "month",
           COALESCE(c.labor_cost, false) AS "laborCategory",
           COALESCE(SUM(l.net_amount_pln), 0)::bigint AS "amount",
           (COUNT(DISTINCT e.id) FILTER (WHERE l.net_amount_pln IS NULL))::int AS "missingRateCount"
      FROM "public"."expenses" e
      JOIN "public"."expense_lines" l ON l.organization_id = e.organization_id AND l.expense_id = e.id
      LEFT JOIN "public"."expense_categories" c ON c.organization_id = e.organization_id AND c.id = e.category_id
     WHERE e.status IN ('APPROVED', 'SETTLED')
       AND e.document_date >= ${from}::date
       AND e.document_date < ${toExclusive}::date
       AND (${allUnits}::boolean OR e.unit_id = ANY(${ids}::uuid[]))
     GROUP BY 1, 2, 3, 4, 5
    UNION ALL
    SELECT 'INCOME',
           i.unit_id::text,
           i.project_id::text,
           to_char(i.document_date, 'YYYY-MM'),
           false,
           COALESCE(SUM(l.net_amount_pln), 0)::bigint,
           (COUNT(DISTINCT i.id) FILTER (WHERE l.net_amount_pln IS NULL))::int
      FROM "public"."incomes" i
      JOIN "public"."income_lines" l ON l.organization_id = i.organization_id AND l.income_id = i.id
     WHERE i.document_date >= ${from}::date
       AND i.document_date < ${toExclusive}::date
       AND (${allUnits}::boolean OR i.unit_id = ANY(${ids}::uuid[]))
     GROUP BY 1, 2, 3, 4, 5`;
  return rows.map((row) => ({ ...row, amount: Number(row.amount) }));
}

/** Sumy z HiraHR; kształt wierszy sprawdził już odbiór zdarzenia (`labor-cost-events.ts`). */
async function loadReceivedMonths(tx: Tx, months: readonly string[]): Promise<ReceivedMonth[]> {
  const rows = await tx.laborCostMonth.findMany({ where: { month: { in: [...months] } }, orderBy: { month: "asc" } });
  return rows.map((row) => ({
    month: row.month,
    amountMinor: Number(row.amount),
    employeeCount: row.employeeCount,
    missingCount: row.missingCount,
    receivedAt: row.receivedAt,
    units: row.units as unknown as HirahrLaborCostUnitRow[],
    projects: row.projects as unknown as HirahrLaborCostProjectRow[],
  }));
}

interface ReportInput {
  readonly entries: readonly EntryAggregate[];
  readonly receivedMonths: readonly ReceivedMonth[];
  /** Miesiące z sumami z HiraHR. */
  readonly received: ReadonlySet<string>;
}

function buildUnitRows(
  input: ReportInput,
  units: Awaited<ReturnType<typeof openReport>>["snapshot"]["units"],
  visibleUnitIds: readonly string[],
  unitNames: ReadonlyMap<string, string>,
): LaborCostUnitRow[] {
  const laborRows = input.receivedMonths.flatMap((month) => month.units);
  const shown = new Set<string>(visibleUnitIds);
  for (const { unitId } of [...input.entries, ...laborRows]) if (unitId) shown.add(unitId);

  const totals = new Map<string | null, MutableTotals>();
  // Jednostka obejmuje podległe, tak jak w pozostałych raportach (ADR-0033)
  const bucketsOf = (unitId: string | null) =>
    (unitId === null ? [null] : unitWithAncestors(units, unitId).filter((id) => shown.has(id))).map((id) => {
      const bucket = totals.get(id) ?? emptyTotals();
      totals.set(id, bucket);
      return bucket;
    });
  const withSmaller = new Set<string | null>();
  for (const entry of input.entries) {
    for (const bucket of bucketsOf(entry.unitId)) addEntry(bucket, entry, input.received);
  }
  for (const row of laborRows) {
    for (const bucket of bucketsOf(row.unitId)) addLaborCost(bucket, row.amountMinor);
    if (row.includesSmaller) withSmaller.add(row.unitId);
  }

  const rows: LaborCostUnitRow[] = layoutUnitTree(units, shown, unitNames).map((unit) => ({
    ...unit,
    ...(totals.get(unit.unitId) ?? emptyTotals()),
    includesSmaller: withSmaller.has(unit.unitId),
  }));
  const wholeCompany = totals.get(null);
  if (wholeCompany) {
    rows.push({
      unitId: null,
      unitName: null,
      parentId: null,
      depth: 0,
      ...wholeCompany,
      includesSmaller: withSmaller.has(null),
    });
  }
  return rows;
}

const PROJECT_KIND_ORDER: readonly LaborCostProjectKind[] = ["PROJECT", "OTHER_PROJECTS", "OUTSIDE_PROJECTS"];

function buildProjectRows(input: ReportInput, projectNames: ReadonlyMap<string, string>): LaborCostProjectRow[] {
  type MutableRow = { -readonly [K in keyof LaborCostProjectRow]: LaborCostProjectRow[K] };
  const rows = new Map<string, MutableRow>();
  const rowOf = (kind: LaborCostProjectKind, projectId: string | null): MutableRow => {
    const key = projectId ?? kind;
    const row = rows.get(key) ?? {
      kind,
      projectId,
      projectName: projectId ? (projectNames.get(projectId) ?? null) : null,
      ...emptyTotals(),
      laborMinutes: null,
      laborCostMonths: 0,
      includesSmaller: false,
    };
    rows.set(key, row);
    return row;
  };

  // Wpisy bez projektu są w sumach firmy, a nie przy projektach
  for (const entry of input.entries) {
    if (entry.projectId) addEntry(rowOf("PROJECT", entry.projectId), entry, input.received);
  }
  for (const labor of input.receivedMonths.flatMap((month) => month.projects)) {
    const row = rowOf(labor.kind, labor.projectId);
    addLaborCost(row, labor.amountMinor);
    row.laborMinutes = (row.laborMinutes ?? 0) + labor.minutes;
    row.laborCostMonths += 1;
    row.includesSmaller ||= labor.includesSmaller;
  }
  return [...rows.values()].sort(
    (a, b) =>
      PROJECT_KIND_ORDER.indexOf(a.kind) - PROJECT_KIND_ORDER.indexOf(b.kind) ||
      b.resultAmount - a.resultAmount ||
      (a.projectName ?? "").localeCompare(b.projectName ?? "", "pl"),
  );
}

/** `GET /reports/labor-costs`: koszty pracy jednostek, wynik po nich i rentowność projektów. */
export async function getLaborCostReport(caller: Caller, searchParams: URLSearchParams): Promise<LaborCostReport> {
  const request = await openReport(caller, searchParams, (snapshot) => {
    if (!canReadLaborCosts(snapshot)) {
      throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do kosztów pracy");
    }
  });
  const unitNames = await tryGetOrganizationUnitNames(caller);
  const { entries, receivedMonths, projects } = await withUser(getDb(), caller, async (tx) => ({
    entries: await loadEntries(tx, request.periodStart, request.endExclusive, request.filter.unitIds),
    receivedMonths: await loadReceivedMonths(tx, request.months),
    projects: request.unitId ? [] : await tx.kivotasksProject.findMany({ select: { projectId: true, name: true } }),
  }));

  const selected = request.filter.unitIds && new Set(request.filter.unitIds);
  // Koszt pracy wybranej jednostki to suma jej wierszy; HiraHR podaje osobno każdą jednostkę bez podległych
  const visibleMonths = receivedMonths.map((month) =>
    selected ? { ...month, units: month.units.filter((row) => row.unitId && selected.has(row.unitId)) } : month,
  );
  const input: ReportInput = {
    entries,
    receivedMonths: visibleMonths,
    received: new Set(receivedMonths.map((month) => month.month)),
  };

  const totals = emptyTotals();
  const months = new Map(request.months.map((month) => [month, emptyTotals()]));
  for (const entry of entries) {
    addEntry(totals, entry, input.received);
    const bucket = months.get(entry.month);
    if (bucket) addEntry(bucket, entry, input.received);
  }
  for (const month of visibleMonths) {
    for (const row of month.units) {
      addLaborCost(totals, row.amountMinor);
      addLaborCost(months.get(month.month)!, row.amountMinor);
    }
  }

  const receivedByMonth = new Map(receivedMonths.map((month) => [month.month, month]));
  const monthRows: LaborCostMonthRow[] = [...months.entries()].map(([month, values]) => {
    const received = receivedByMonth.get(month);
    return {
      month,
      ...values,
      received: received
        ? {
            receivedAt: received.receivedAt.toISOString(),
            employeeCount: received.employeeCount,
            missingCount: received.missingCount,
          }
        : null,
    };
  });

  return {
    period: request.period,
    periodStart: request.periodStart,
    periodEnd: request.periodEnd,
    unitId: request.unitId,
    totals,
    months: monthRows,
    units: buildUnitRows(input, request.snapshot.units, request.filter.visibleUnitIds, unitNames),
    projects:
      projects.length > 0
        ? buildProjectRows(input, new Map(projects.map((project) => [project.projectId, project.name])))
        : null,
  };
}
