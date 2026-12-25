/**
 * Koszty pracy i rentowność projektów w raportach FynraFinance (K-19, ADR-0128).
 *
 * HiraHR przekazuje same sumy miesiąca na jednostkę i projekt, każdą co najmniej trzech osób. Raport zestawia je
 * z przychodami i wydatkami (netto w złotych, według daty dokumentu, jak `ReportSummary`). Widzi go osoba
 * z `labor_costs.read` i `reports.read` w zakresie całej firmy.
 */
import { z } from "zod";
import { BudgetPeriod } from "./budgets.js";
import { DateOnly, YearMonth } from "./expenses.js";

/** Sumy netto PLN w groszach. */
export const LaborCostTotals = z.object({
  incomeAmount: z.number().int(),
  /** Wydatki zaakceptowane i rozliczone, bez `skippedCostAmount`. */
  costAmount: z.number().int(),
  /**
   * Wydatki z kategorii oznaczonych jako „koszty pracy” w miesiącach z sumami z HiraHR. Raport je pomija, bo te same
   * pieniądze są już w `laborCostAmount`.
   */
  skippedCostAmount: z.number().int(),
  /** Szacunkowy koszt pracy z HiraHR; `null`, gdy nie ma osobnej sumy. */
  laborCostAmount: z.number().int().min(0).nullable(),
  /** Przychody minus wydatki minus koszt pracy (bez niego, gdy `laborCostAmount` to `null`). */
  resultAmount: z.number().int(),
  /** Przychody i wydatki w walucie obcej bez kursu (niewliczone kwotą). */
  missingRateCount: z.number().int().min(0),
});
export type LaborCostTotals = z.infer<typeof LaborCostTotals>;

export const LaborCostMonthRow = LaborCostTotals.extend({
  month: YearMonth,
  /** Sumy przekazane z HiraHR za ten miesiąc, zawsze dla całej firmy; `null`, gdy ich nie ma. */
  received: z
    .object({
      receivedAt: z.string(),
      /** Ile osób jest w sumach. */
      employeeCount: z.number().int().min(3),
      /** Ile osób pominięto, bo w HiraHR brakuje danych. */
      missingCount: z.number().int().min(0),
    })
    .nullable(),
});
export type LaborCostMonthRow = z.infer<typeof LaborCostMonthRow>;

export const LaborCostUnitRow = LaborCostTotals.extend({
  /** `null`: wydatki bez jednostki i koszty pracy przypisane do całej firmy. */
  unitId: z.uuid().nullable(),
  unitName: z.string().nullable(),
  parentId: z.uuid().nullable(),
  /** Poziom w drzewie jednostek (0 dla najwyższych). */
  depth: z.number().int().min(0),
  /** Suma jednostki zawiera koszt mniejszych zespołów, których nie da się pokazać osobno. */
  includesSmaller: z.boolean(),
});
export type LaborCostUnitRow = z.infer<typeof LaborCostUnitRow>;

/** Projekt, wszystkie małe projekty razem albo praca poza projektami. Dwa ostatnie mają tylko koszt pracy. */
export const LABOR_COST_PROJECT_KINDS = ["PROJECT", "OTHER_PROJECTS", "OUTSIDE_PROJECTS"] as const;
export const LaborCostProjectKind = z.enum(LABOR_COST_PROJECT_KINDS);
export type LaborCostProjectKind = (typeof LABOR_COST_PROJECT_KINDS)[number];

export const LaborCostProjectRow = LaborCostTotals.extend({
  kind: LaborCostProjectKind,
  /** Projekt z KivoTasks przy `PROJECT`, w pozostałych wierszach `null`. */
  projectId: z.uuid().nullable(),
  /** `null`, gdy KivoTasks nie przysłał jeszcze nazwy. */
  projectName: z.string().nullable(),
  /** Czas pracy z KivoTasks w minutach; `null`, gdy nie ma osobnej sumy. */
  laborMinutes: z.number().int().min(0).nullable(),
  /** W ilu miesiącach okresu projekt ma osobną sumę kosztów pracy. W pozostałych jest w „Innych projektach”. */
  laborCostMonths: z.number().int().min(0),
  /** Suma zawiera też małe projekty, których nie da się pokazać osobno. */
  includesSmaller: z.boolean(),
});
export type LaborCostProjectRow = z.infer<typeof LaborCostProjectRow>;

export const LaborCostReport = z.object({
  period: BudgetPeriod,
  periodStart: DateOnly,
  /** Ostatni dzień okresu. */
  periodEnd: DateOnly,
  unitId: z.uuid().nullable(),
  totals: LaborCostTotals,
  /** Każdy miesiąc okresu. */
  months: z.array(LaborCostMonthRow),
  /** Jednostki w kolejności drzewa, każda razem ze swoimi zespołami. */
  units: z.array(LaborCostUnitRow),
  /**
   * Projekty z przychodami, wydatkami albo kosztem pracy, od najwyższego wyniku. `null` przy wybranej jednostce, bo
   * HiraHR podaje koszt projektu tylko dla całej firmy, oraz gdy firma nie ma projektów z KivoTasks.
   */
  projects: z.array(LaborCostProjectRow).nullable(),
});
export type LaborCostReport = z.infer<typeof LaborCostReport>;
