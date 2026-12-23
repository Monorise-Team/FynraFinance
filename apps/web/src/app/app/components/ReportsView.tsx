"use client";

import {
  BUDGET_PERIODS,
  type BudgetPeriod,
  type Capabilities,
  type FynraFinanceClient,
  type ReportCategoryRow,
  type ReportMonthRow,
  type ReportSummary,
  type ReportSummaryQuery,
  type ReportTotals,
  type ReportUnitRow,
  type Unit,
} from "@fynrafinance/client";
import { Banner, Button, Card, EmptyState, Select, Skeleton, cn } from "@monorise-team/ui";
import { AlertTriangle, BarChart3, Download, FileArchive } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import {
  BUDGET_PERIOD_LABELS,
  budgetPeriodLabel,
  budgetPeriodStarts,
  currentYearInPoland,
  defaultBudgetPeriodStart,
} from "../budget-ui";
import { formatMoney, orderUnitsAsTree } from "../expense-ui";
import { itemsCountLabel, monthLabel, shareWidth, shortMonthLabel } from "../report-ui";
import { useLoad } from "./use-load";

/** Lata do wyboru: trzy wstecz i bieżący (plus wybrany, gdy jest dalej). */
function yearOptions(selected: number): number[] {
  const current = currentYearInPoland();
  const years = new Set<number>([selected]);
  for (let year = current - 3; year <= current; year += 1) years.add(year);
  return [...years].sort((a, b) => a - b);
}

/**
 * Widok „Raporty”: przychody, koszty i wynik okresu netto w złotych, według jednostek (z zespołami),
 * kategorii i miesięcy, z plikiem CSV. Księgowość otwiera stąd eksport miesiąca dla biura rachunkowego.
 */
export function ReportsView({
  client,
  capabilities,
  units,
  version,
  canDownload,
  onExport,
}: {
  client: FynraFinanceClient;
  capabilities: Capabilities;
  units: readonly Unit[];
  version: number;
  /** W trybie wsparcia (ADR-0119) raport można tylko oglądać. */
  canDownload: boolean;
  onExport: () => void;
}) {
  const allowed = capabilities.readReports;
  const canExport = capabilities.manageEntries;
  const [year, setYear] = useState(() => currentYearInPoland());
  const [period, setPeriod] = useState<BudgetPeriod>("QUARTER");
  const [periodStart, setPeriodStart] = useState(() => defaultBudgetPeriodStart("QUARTER", currentYearInPoland()));
  const [unitId, setUnitId] = useState("");
  const orderedUnits = useMemo(() => orderUnitsAsTree(units), [units]);

  const query = useMemo<ReportSummaryQuery>(
    () => ({ period, periodStart, ...(unitId ? { unitId } : {}) }),
    [period, periodStart, unitId],
  );
  const loaded = useLoad(
    useCallback(
      () => (allowed ? client.reports.summary(query) : Promise.resolve(null as ReportSummary | null)),
      [client, allowed, query],
    ),
    `${period}#${periodStart}#${unitId}#${version}`,
    "Nie udało się wczytać raportu.",
  );

  const changePeriod = (next: BudgetPeriod) => {
    setPeriod(next);
    setPeriodStart(defaultBudgetPeriodStart(next, year));
  };
  const changeYear = (next: number) => {
    setYear(next);
    setPeriodStart(defaultBudgetPeriodStart(period, next));
  };

  const exportButton = canExport ? (
    <Button variant="outline" size="sm" icon={<FileArchive aria-hidden />} onClick={onExport}>
      Eksport dla biura
    </Button>
  ) : null;

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-text-primary">Raporty</h1>
        <p className="text-sm text-text-secondary">
          Przychody, koszty i wynik jednostek netto w złotych, według daty dokumentu. Koszty to wydatki zaakceptowane i
          rozliczone.
        </p>
      </div>
      {(allowed && canDownload) || exportButton ? (
        <div className="flex flex-wrap gap-2">
          {allowed && canDownload ? (
            <Button asChild variant="outline" size="sm">
              <a href={client.reports.summaryCsvUrl(query)} download>
                <Download className="size-4" aria-hidden />
                Pobierz CSV
              </a>
            </Button>
          ) : null}
          {exportButton}
        </div>
      ) : null}
    </div>
  );

  if (!allowed) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <Card surface="middle" className="p-6">
          <EmptyState
            icon={<BarChart3 aria-hidden />}
            title="Nie masz dostępu do raportów"
            description={
              canExport
                ? "Sumy jednostek widzą osoby z dostępem do raportów. Eksport miesiąca dla biura rachunkowego masz pod przyciskiem „Eksport dla biura”."
                : "Raporty widzą zarząd, kierownicy jednostek i księgowość. Dostęp włącza Owner firmy."
            }
          />
        </Card>
      </div>
    );
  }

  const summary = loaded.value;
  const periodName = budgetPeriodLabel(period, periodStart);

  return (
    <div className="flex flex-col gap-5">
      {header}
      <Card surface="middle" className="flex flex-col gap-5 p-5">
        <div className="grid gap-3 sm:grid-cols-4">
          <Select label="Rok" value={String(year)} onChange={(event) => changeYear(Number(event.target.value))}>
            {yearOptions(year).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </Select>
          <Select label="Okres" value={period} onChange={(event) => changePeriod(event.target.value as BudgetPeriod)}>
            {BUDGET_PERIODS.map((value) => (
              <option key={value} value={value}>
                {BUDGET_PERIOD_LABELS[value]}
              </option>
            ))}
          </Select>
          {period === "YEAR" ? (
            <div aria-hidden className="hidden sm:block" />
          ) : (
            <Select
              label={period === "MONTH" ? "Miesiąc" : "Kwartał"}
              value={periodStart}
              onChange={(event) => setPeriodStart(event.target.value)}
            >
              {budgetPeriodStarts(period, year).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          )}
          <Select label="Jednostka" value={unitId} onChange={(event) => setUnitId(event.target.value)}>
            <option value="">Wszystkie</option>
            {orderedUnits.map(({ unit, depth }) => (
              <option key={unit.id} value={unit.id}>
                {`${"  ".repeat(depth)}${unit.name}`}
              </option>
            ))}
          </Select>
        </div>

        {loaded.error ? <Banner tone="danger" message={loaded.error} /> : null}
        {!summary && !loaded.error ? (
          <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie raportu">
            <div className="grid gap-3 sm:grid-cols-3">
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
            </div>
            <Skeleton className="h-32" />
          </div>
        ) : null}
        {summary ? <ReportContent summary={summary} periodName={periodName} /> : null}
      </Card>
    </div>
  );
}

function ReportContent({ summary, periodName }: { summary: ReportSummary; periodName: string }) {
  const { totals } = summary;
  const empty = totals.incomeAmount === 0 && totals.costAmount === 0 && totals.pendingCostAmount === 0;
  if (empty && totals.missingRateCount === 0) {
    return (
      <EmptyState
        icon={<BarChart3 aria-hidden />}
        title={`Brak przychodów i kosztów: ${periodName}`}
        description="W tym okresie nie ma przychodów ani wydatków zaakceptowanych lub złożonych. Wybierz inny okres albo jednostkę."
      />
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <Totals totals={totals} periodName={periodName} />
      <UnitsTable rows={summary.units} />
      <div className="grid gap-6 lg:grid-cols-2">
        <CategoryBars title="Koszty według kategorii" rows={summary.costCategories} emptyText="Brak kosztów." />
        <CategoryBars title="Przychody według kategorii" rows={summary.incomeCategories} emptyText="Brak przychodów." />
      </div>
      {summary.months.length > 1 ? <MonthsChart months={summary.months} /> : null}
    </div>
  );
}

function Totals({ totals, periodName }: { totals: ReportTotals; periodName: string }) {
  const positive = totals.resultAmount >= 0;
  const notes = [
    totals.pendingCostAmount > 0
      ? `W akceptacji: ${formatMoney(totals.pendingCostAmount)} (niewliczone do kosztów)`
      : null,
  ].filter(Boolean);
  return (
    <section className="flex flex-col gap-2" aria-label={`Podsumowanie: ${periodName}`}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Tile label="Przychody" value={formatMoney(totals.incomeAmount)} />
        <Tile label="Koszty" value={formatMoney(totals.costAmount)} />
        <Tile
          label="Wynik"
          value={`${positive && totals.resultAmount > 0 ? "+" : ""}${formatMoney(totals.resultAmount)}`}
          tone={totals.resultAmount === 0 ? undefined : positive ? "success" : "danger"}
        />
      </div>
      {notes.length > 0 ? <p className="text-xs text-text-tertiary">{notes.join(" · ")}</p> : null}
      {totals.missingRateCount > 0 ? (
        <p className="flex items-center gap-1.5 text-xs text-warning">
          <AlertTriangle className="size-3.5" aria-hidden />
          {itemsCountLabel(totals.missingRateCount)} w walucie obcej bez kursu, niewliczone do sum. Księgowość uzupełnia
          kurs w karcie wydatku albo przychodu.
        </p>
      ) : null}
    </section>
  );
}

function Tile({ label, value, tone }: { label: string; value: string; tone?: "success" | "danger" }) {
  return (
    <div className="flex flex-col gap-1 rounded-control border border-border-primary px-4 py-3">
      <span className="text-xs tracking-wide text-text-tertiary uppercase">{label}</span>
      <span
        className={cn(
          "text-lg font-semibold tabular-nums",
          tone === "success" ? "text-success" : tone === "danger" ? "text-danger" : "text-text-primary",
        )}
      >
        {value}
      </span>
    </div>
  );
}

function resultClass(amount: number): string {
  if (amount > 0) return "text-success";
  if (amount < 0) return "text-danger";
  return "text-text-secondary";
}

function UnitsTable({ rows }: { rows: readonly ReportUnitRow[] }) {
  const shown = rows.filter(
    (row) =>
      row.total.incomeAmount !== 0 ||
      row.total.costAmount !== 0 ||
      row.total.pendingCostAmount !== 0 ||
      row.total.missingRateCount !== 0,
  );
  if (shown.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold text-text-primary">Jednostki</h2>
      <p className="text-xs text-text-tertiary">Kwoty jednostki razem z jej zespołami.</p>
      <div className="-mx-2 overflow-x-auto">
        <table className="w-full min-w-[32rem] text-sm">
          <thead>
            <tr className="text-left text-xs tracking-wide text-text-tertiary uppercase">
              <th scope="col" className="px-2 py-1.5 font-medium">
                Jednostka
              </th>
              <th scope="col" className="px-2 py-1.5 text-right font-medium">
                Przychody
              </th>
              <th scope="col" className="px-2 py-1.5 text-right font-medium">
                Koszty
              </th>
              <th scope="col" className="px-2 py-1.5 text-right font-medium">
                Wynik
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={row.unitId ?? "none"} className="border-t border-border-soft">
                <th
                  scope="row"
                  className="px-2 py-2 text-left font-normal text-text-primary"
                  style={{ paddingLeft: `${0.5 + row.depth * 1}rem` }}
                >
                  <span className="flex flex-col">
                    <span className={row.depth === 0 ? "font-medium" : undefined}>
                      {row.unitId === null ? "Bez jednostki" : (row.unitName ?? "Jednostka")}
                    </span>
                    {row.total.pendingCostAmount > 0 ? (
                      <span className="text-xs text-text-tertiary">
                        w akceptacji {formatMoney(row.total.pendingCostAmount)}
                      </span>
                    ) : null}
                  </span>
                </th>
                <td className="px-2 py-2 text-right text-text-primary tabular-nums">
                  {formatMoney(row.total.incomeAmount)}
                </td>
                <td className="px-2 py-2 text-right text-text-primary tabular-nums">
                  {formatMoney(row.total.costAmount)}
                </td>
                <td
                  className={cn("px-2 py-2 text-right font-medium tabular-nums", resultClass(row.total.resultAmount))}
                >
                  {formatMoney(row.total.resultAmount)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function CategoryBars({
  title,
  rows,
  emptyText,
}: {
  title: string;
  rows: readonly ReportCategoryRow[];
  emptyText: string;
}) {
  const total = rows.reduce((sum, row) => sum + Math.max(0, row.amount), 0);
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold text-text-primary">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-text-secondary">{emptyText}</p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {rows.map((row) => {
            const name = row.categoryId === null ? "Bez kategorii" : (row.categoryName ?? "Kategoria");
            const width = shareWidth(row.amount, total);
            return (
              <li key={row.categoryId ?? "none"} className="flex flex-col gap-1">
                <span className="flex items-start justify-between gap-3 text-sm">
                  <span className="min-w-0 break-words text-text-primary">{name}</span>
                  <span className="shrink-0 text-text-primary tabular-nums">
                    {formatMoney(row.amount)} <span className="text-xs text-text-tertiary">{Math.round(width)}%</span>
                  </span>
                </span>
                <div
                  className="flex h-1.5 w-full overflow-hidden rounded-full bg-progress-track"
                  role="img"
                  aria-label={`${name}: ${formatMoney(row.amount)}, ${Math.round(width)}%`}
                >
                  <div className="h-full bg-accent" style={{ width: `${width}%` }} />
                </div>
                {row.missingRateCount > 0 ? (
                  <span className="text-xs text-warning">{itemsCountLabel(row.missingRateCount)} bez kursu</span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function MonthsChart({ months }: { months: readonly ReportMonthRow[] }) {
  const max = Math.max(1, ...months.map((month) => Math.max(month.incomeAmount, month.costAmount)));
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-text-primary">Miesiące</h2>
        <span className="flex items-center gap-3 text-xs text-text-secondary">
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-success" aria-hidden />
            Przychody
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-accent" aria-hidden />
            Koszty
          </span>
        </span>
      </div>
      <ul className="flex flex-col gap-2">
        {months.map((month) => (
          <li
            key={month.month}
            className="grid grid-cols-[3rem_1fr_auto] items-center gap-3 text-sm"
            aria-label={`${monthLabel(month.month)}: przychody ${formatMoney(month.incomeAmount)}, koszty ${formatMoney(month.costAmount)}, wynik ${formatMoney(month.resultAmount)}`}
          >
            <span className="text-text-secondary" title={monthLabel(month.month)}>
              {shortMonthLabel(month.month)}
            </span>
            <span className="flex flex-col gap-1" aria-hidden>
              <span className="flex h-1.5 w-full overflow-hidden rounded-full bg-progress-track">
                <span className="h-full bg-success" style={{ width: `${shareWidth(month.incomeAmount, max)}%` }} />
              </span>
              <span className="flex h-1.5 w-full overflow-hidden rounded-full bg-progress-track">
                <span className="h-full bg-accent" style={{ width: `${shareWidth(month.costAmount, max)}%` }} />
              </span>
            </span>
            <span className={cn("w-28 text-right tabular-nums", resultClass(month.resultAmount))} aria-hidden>
              {formatMoney(month.resultAmount)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
