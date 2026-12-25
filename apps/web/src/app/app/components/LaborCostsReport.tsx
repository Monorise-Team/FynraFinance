"use client";

import type {
  FynraFinanceClient,
  LaborCostMonthRow,
  LaborCostProjectRow,
  LaborCostReport,
  LaborCostTotals,
  LaborCostUnitRow,
  ReportSummaryQuery,
} from "@fynrafinance/client";
import { Banner, Card, EmptyState, Skeleton } from "@monorise-team/ui";
import { Coins } from "lucide-react";
import { useCallback, type ReactNode } from "react";
import { formatMoney } from "../expense-ui";
import {
  laborCostMonthNote,
  laborCostProjectName,
  laborCostProjectNotes,
  laborCostUnitName,
  monthLabel,
} from "../report-ui";
import { AmountCell, AmountTable, NameCell, ResultTile, Tile } from "./report-parts";
import { useLoad } from "./use-load";

/**
 * Koszty pracy i rentowność projektów w „Raportach” (K-19, ADR-0128): sumy z HiraHR razem z przychodami i wydatkami.
 * Kwot jednej osoby tu nie ma, bo HiraHR przekazuje tylko sumy od trzech osób.
 */
export function LaborCostsReport({
  client,
  query,
  periodName,
  version,
}: {
  client: FynraFinanceClient;
  query: ReportSummaryQuery;
  periodName: string;
  version: number;
}) {
  const loaded = useLoad(
    useCallback(() => client.reports.laborCosts(query), [client, query]),
    `${JSON.stringify(query)}#${version}`,
    "Nie udało się wczytać kosztów pracy.",
  );
  const report = loaded.value;

  if (!report) {
    return (
      <ReportCard title="Koszty pracy">
        {loaded.error ? (
          <Banner tone="danger" message={loaded.error} />
        ) : (
          <div className="flex flex-col gap-3" aria-busy="true" aria-label="Wczytywanie kosztów pracy">
            <Skeleton className="h-20" />
            <Skeleton className="h-32" />
          </div>
        )}
      </ReportCard>
    );
  }
  return (
    <>
      <LaborCosts report={report} periodName={periodName} />
      <Projects report={report} />
    </>
  );
}

function ReportCard({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card surface="middle" className="flex flex-col gap-5 p-5">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-base font-semibold text-text-primary">{title}</h2>
        {description ? <p className="text-sm text-text-secondary">{description}</p> : null}
      </div>
      {children}
    </Card>
  );
}

function LaborCosts({ report, periodName }: { report: LaborCostReport; periodName: string }) {
  if (report.months.every((month) => month.received === null)) {
    return (
      <ReportCard title="Koszty pracy">
        <EmptyState
          icon={<Coins aria-hidden />}
          title={`Brak kosztów pracy: ${periodName}`}
          description="Kadry przekazują je z HiraHR raz w miesiącu, w widoku „Koszty pracy”. Są to same sumy, bez pensji poszczególnych osób."
        />
      </ReportCard>
    );
  }
  return (
    <ReportCard
      title="Koszty pracy"
      description="Szacunkowy koszt pracy z HiraHR, tylko w sumach od trzech osób, i wynik po jego odjęciu."
    >
      <TotalsSection report={report} periodName={periodName} />
      <MonthsSection report={report} />
      <UnitsSection rows={report.units} />
    </ReportCard>
  );
}

function TotalsSection({ report, periodName }: { report: LaborCostReport; periodName: string }) {
  const { totals } = report;
  return (
    <section className="flex flex-col gap-2" aria-label={`Wynik po kosztach pracy: ${periodName}`}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Przychody" value={formatMoney(totals.incomeAmount)} />
        <Tile label="Koszty" value={formatMoney(totals.costAmount)} />
        <Tile label="Koszt pracy" value={totals.laborCostAmount === null ? "—" : formatMoney(totals.laborCostAmount)} />
        <ResultTile label="Wynik po kosztach pracy" amount={totals.resultAmount} />
      </div>
      {totals.laborCostAmount === null ? (
        <p className="text-xs text-text-tertiary">
          Ta jednostka nie ma osobnej sumy, bo HiraHR podaje tylko sumy od trzech osób. Wynik jest bez kosztu pracy.
        </p>
      ) : null}
      {totals.skippedCostAmount !== 0 ? (
        <p className="text-xs text-text-tertiary">
          Bez wydatków z kategorii kosztów pracy ({formatMoney(totals.skippedCostAmount)}), bo te pieniądze są już w
          sumach z HiraHR.
        </p>
      ) : null}
    </section>
  );
}

function MonthsSection({ report }: { report: LaborCostReport }) {
  const [only] = report.months;
  if (report.months.length === 1 && only) {
    return <p className="text-sm text-text-secondary">{laborCostMonthNote(only.received)}</p>;
  }
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold text-text-primary">Miesiące</h3>
      {report.unitId ? (
        <p className="text-xs text-text-tertiary">Liczba osób dotyczy całej firmy, a kwoty wybranej jednostki.</p>
      ) : null}
      <AmountTable
        caption="Koszt pracy i wynik w miesiącach"
        firstColumn="Miesiąc"
        columns={["Koszt pracy", "Wynik po kosztach pracy"]}
        className="min-w-[28rem]"
      >
        {report.months.map((month) => (
          <MonthRow key={month.month} month={month} />
        ))}
      </AmountTable>
    </section>
  );
}

function MonthRow({ month }: { month: LaborCostMonthRow }) {
  return (
    <tr className="border-t border-border-primary">
      <NameCell name={monthLabel(month.month)} notes={[laborCostMonthNote(month.received)]} />
      <AmountCell amount={month.laborCostAmount} />
      <AmountCell amount={month.resultAmount} result />
    </tr>
  );
}

function hasAmounts(row: LaborCostTotals): boolean {
  return row.incomeAmount !== 0 || row.costAmount !== 0 || row.skippedCostAmount !== 0 || row.laborCostAmount !== null;
}

function UnitsSection({ rows }: { rows: readonly LaborCostUnitRow[] }) {
  const shown = rows.filter(hasAmounts);
  if (shown.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold text-text-primary">Jednostki</h3>
      <p className="text-xs text-text-tertiary">
        Kwoty jednostki razem z jej zespołami. Kreska oznacza, że jednostka nie ma osobnej sumy, a jej wynik jest bez
        kosztu pracy.
      </p>
      <AmountTable
        caption="Wynik jednostek po kosztach pracy"
        firstColumn="Jednostka"
        columns={["Przychody", "Koszty", "Koszt pracy", "Wynik po kosztach pracy"]}
        className="min-w-[40rem]"
      >
        {shown.map((row) => (
          <tr key={row.unitId ?? "none"} className="border-t border-border-primary">
            <NameCell
              name={laborCostUnitName(row)}
              depth={row.depth}
              notes={[row.includesSmaller ? "w tym mniejsze zespoły" : null]}
            />
            <AmountCell amount={row.incomeAmount} />
            <AmountCell amount={row.costAmount} />
            <AmountCell amount={row.laborCostAmount} />
            <AmountCell amount={row.resultAmount} result />
          </tr>
        ))}
      </AmountTable>
    </section>
  );
}

/** Rentowność projektów; firma bez projektów z KivoTasks nie ma tej części. */
function Projects({ report }: { report: LaborCostReport }) {
  if (report.projects === null && report.unitId === null) return null;
  const receivedMonths = report.months.filter((month) => month.received !== null).length;
  return (
    <ReportCard
      title="Rentowność projektów"
      description="Projekty z KivoTasks: przychody minus wydatki minus koszt pracy."
    >
      {report.projects === null ? (
        <p className="text-sm text-text-secondary">
          Rentowność projektów liczy się dla całej firmy. Wybierz „Wszystkie” w polu „Jednostka”.
        </p>
      ) : report.projects.length === 0 ? (
        <p className="text-sm text-text-secondary">
          W tym okresie żaden projekt nie ma przychodów, wydatków ani kosztu pracy. Projekt wybiera się przy przychodzie
          i w karcie złożonego wydatku.
        </p>
      ) : (
        <AmountTable
          caption="Rentowność projektów"
          firstColumn="Projekt"
          columns={["Przychody", "Wydatki", "Koszt pracy", "Wynik"]}
          className="min-w-[40rem]"
        >
          {report.projects.map((row) => (
            <ProjectRow key={row.projectId ?? row.kind} row={row} receivedMonths={receivedMonths} />
          ))}
        </AmountTable>
      )}
    </ReportCard>
  );
}

function ProjectRow({ row, receivedMonths }: { row: LaborCostProjectRow; receivedMonths: number }) {
  // Praca bez osobnego projektu ma tylko koszt, więc wynik nic by nie mówił
  const project = row.kind === "PROJECT";
  return (
    <tr className="border-t border-border-primary">
      <NameCell name={laborCostProjectName(row)} notes={laborCostProjectNotes(row, receivedMonths)} />
      <AmountCell amount={project ? row.incomeAmount : null} />
      <AmountCell amount={project ? row.costAmount : null} />
      <AmountCell amount={row.laborCostAmount} />
      <AmountCell amount={project ? row.resultAmount : null} result />
    </tr>
  );
}
