/**
 * Kontrakty raportów, eksportu dla biura rachunkowego i terminu przechowywania dokumentów FynraFinance
 * (etap 3, ADR-0111).
 *
 * Raporty liczą kwoty netto w złotych (grosze) według daty dokumentu, tak jak budżety: koszty to wydatki
 * zaakceptowane i rozliczone, wydatki czekające na akceptację są osobno (`pendingCostAmount`), przychody
 * to wszystkie wpisane przychody. Pozycje w walucie obcej bez kursu nie wliczają się do sum.
 */
import { z } from "zod";
import { BudgetPeriod } from "./budgets.js";
import { DateOnly, YearMonth } from "./expenses.js";

// ── Termin przechowywania dokumentów ────────────────────────────────────────

/**
 * Ile lat po roku dokumentu przechowujemy dokumenty księgowe: przedawnienie podatku mija 5 lat od końca
 * roku, w którym minął termin zapłaty (podatek roczny za rok dokumentu płaci się w roku następnym).
 */
export const DOCUMENT_RETENTION_YEARS_AFTER_DOCUMENT_YEAR = 6;

/** Ostatni dzień przechowywania dokumentu z danego dnia (`RRRR-MM-DD`), np. 2027-03-14 → 2033-12-31. */
export function documentRetentionUntil(documentDate: string | null): string | null {
  if (!documentDate) return null;
  const year = Number(documentDate.slice(0, 4));
  if (!Number.isInteger(year)) return null;
  return `${year + DOCUMENT_RETENTION_YEARS_AFTER_DOCUMENT_YEAR}-12-31`;
}

// ── Raport ──────────────────────────────────────────────────────────────────

export const ReportSummaryQuery = z.object({
  period: BudgetPeriod,
  /** Pierwszy dzień okresu: 1. dzień miesiąca, kwartału albo roku. */
  periodStart: DateOnly,
  /** Jednostka firmy razem z jej poddrzewem; bez niej cały zakres osoby. */
  unitId: z.uuid().optional(),
});
export type ReportSummaryQuery = z.input<typeof ReportSummaryQuery>;

/** Sumy netto PLN w groszach. */
export const ReportTotals = z.object({
  incomeAmount: z.number().int(),
  costAmount: z.number().int(),
  /** Wydatki złożone i czekające na akceptację (niewliczone do kosztów). */
  pendingCostAmount: z.number().int(),
  /** Przychody minus koszty. */
  resultAmount: z.number().int(),
  /** Pozycje w walucie obcej bez kursu (niewliczone kwotą): przychody, koszty i wydatki w akceptacji. */
  missingRateCount: z.number().int().min(0),
});
export type ReportTotals = z.infer<typeof ReportTotals>;

export const ReportUnitRow = z.object({
  /** `null`: wydatki bez jednostki (widoczne tylko w zakresie całej firmy). */
  unitId: z.uuid().nullable(),
  unitName: z.string().nullable(),
  parentId: z.uuid().nullable(),
  /** Poziom w drzewie widocznych jednostek (0 dla najwyższych). */
  depth: z.number().int().min(0),
  /** Sumy samej jednostki. */
  own: ReportTotals,
  /** Sumy jednostki razem z jej zespołami. */
  total: ReportTotals,
});
export type ReportUnitRow = z.infer<typeof ReportUnitRow>;

export const ReportCategoryRow = z.object({
  /** `null`: bez kategorii. */
  categoryId: z.uuid().nullable(),
  categoryName: z.string().nullable(),
  amount: z.number().int(),
  missingRateCount: z.number().int().min(0),
});
export type ReportCategoryRow = z.infer<typeof ReportCategoryRow>;

export const ReportMonthRow = ReportTotals.extend({
  month: YearMonth,
});
export type ReportMonthRow = z.infer<typeof ReportMonthRow>;

export const ReportSummary = z.object({
  period: BudgetPeriod,
  periodStart: DateOnly,
  /** Ostatni dzień okresu. */
  periodEnd: DateOnly,
  unitId: z.uuid().nullable(),
  totals: ReportTotals,
  /** Jednostki w kolejności drzewa (rodzic przed zespołami, alfabetycznie). */
  units: z.array(ReportUnitRow),
  /** Koszty (zaakceptowane i rozliczone) według kategorii, od największych. */
  costCategories: z.array(ReportCategoryRow),
  /** Przychody według kategorii, od największych. */
  incomeCategories: z.array(ReportCategoryRow),
  /** Każdy miesiąc okresu. */
  months: z.array(ReportMonthRow),
  /**
   * Firma ma za ten okres koszty pracy z HiraHR, a ten raport ich nie obejmuje (dopisek „bez kosztów pracy”).
   * Razem z nimi liczy `LaborCostReport` dla osoby z `labor_costs.read` (ADR-0128).
   */
  laborCostsExcluded: z.boolean(),
});
export type ReportSummary = z.infer<typeof ReportSummary>;

// ── Eksport dla biura rachunkowego ──────────────────────────────────────────

/** Najwięcej dokumentów w jednym eksporcie. */
export const MAX_EXPORT_DOCUMENTS = 2000;
/** Największy łączny rozmiar dokumentów w jednym eksporcie (2 GB). */
export const MAX_EXPORT_DOCUMENT_BYTES = 2 * 1024 * 1024 * 1024;

export const AccountingExportQuery = z.object({
  month: YearMonth,
  /** Jednostka firmy razem z jej poddrzewem; bez niej cały zakres osoby. */
  unitId: z.uuid().optional(),
  /** `true`: tylko rozliczone wydatki; domyślnie zaakceptowane i rozliczone. */
  settledOnly: z.enum(["true", "false"]).optional(),
});
export type AccountingExportQuery = z.input<typeof AccountingExportQuery>;
