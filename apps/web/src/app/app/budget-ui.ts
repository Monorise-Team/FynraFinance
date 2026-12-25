import type { BudgetPeriod } from "@fynrafinance/client";
import type { BadgeTone } from "@monorise-team/ui";
import { todayInPoland } from "./expense-ui";

const MONTH_NAMES = [
  "styczeń",
  "luty",
  "marzec",
  "kwiecień",
  "maj",
  "czerwiec",
  "lipiec",
  "sierpień",
  "wrzesień",
  "październik",
  "listopad",
  "grudzień",
] as const;

const QUARTER_NAMES = ["I", "II", "III", "IV"] as const;

/** Rodzaje okresu budżetu w formularzu i filtrze. */
export const BUDGET_PERIOD_LABELS: Record<BudgetPeriod, string> = {
  MONTH: "Miesiąc",
  QUARTER: "Kwartał",
  YEAR: "Rok",
};

/** Rodzaje okresu w liczbie mnogiej (filtr widoku „Budżety”). */
export const BUDGET_PERIOD_FILTER_LABELS: Record<BudgetPeriod, string> = {
  MONTH: "Miesięczne",
  QUARTER: "Kwartalne",
  YEAR: "Roczne",
};

/** Bieżący rok w Polsce. */
export function currentYearInPoland(now: Date = new Date()): number {
  return Number(todayInPoland(now).slice(0, 4));
}

/** Okres po polsku jak na serwerze, np. „luty 2027”, „I kwartał 2027”, „rok 2027”. */
export function budgetPeriodLabel(period: BudgetPeriod, periodStart: string): string {
  const year = periodStart.slice(0, 4);
  const month = Number(periodStart.slice(5, 7));
  if (period === "MONTH") return `${MONTH_NAMES[month - 1] ?? periodStart} ${year}`;
  if (period === "QUARTER") return `${QUARTER_NAMES[Math.floor((month - 1) / 3)] ?? "?"} kwartał ${year}`;
  return `rok ${year}`;
}

/** Pierwsze dni okresów roku do wyboru w formularzu, np. 12 miesięcy albo 4 kwartały. */
export function budgetPeriodStarts(period: BudgetPeriod, year: number): { value: string; label: string }[] {
  const months =
    period === "MONTH" ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : period === "QUARTER" ? [1, 4, 7, 10] : [1];
  return months.map((month) => {
    const value = `${year}-${String(month).padStart(2, "0")}-01`;
    return { value, label: budgetPeriodLabel(period, value) };
  });
}

/**
 * Domyślny okres w formularzu: bieżący miesiąc albo kwartał, gdy wybrany rok jest bieżący,
 * a w innym roku pierwszy okres tego roku.
 */
export function defaultBudgetPeriodStart(period: BudgetPeriod, year: number, today: string = todayInPoland()): string {
  const currentYear = Number(today.slice(0, 4));
  if (period === "YEAR" || year !== currentYear) return `${year}-01-01`;
  const month = Number(today.slice(5, 7));
  const startMonth = period === "QUARTER" ? Math.floor((month - 1) / 3) * 3 + 1 : month;
  return `${year}-${String(startMonth).padStart(2, "0")}-01`;
}

export type BudgetLevel = "ok" | "warning" | "over";

/** Poziom wykorzystania: do 80% w porządku, od 80% ostrzeżenie, od 100% przekroczony. */
export function budgetLevel(usedPercent: number): BudgetLevel {
  if (usedPercent >= 100) return "over";
  if (usedPercent >= 80) return "warning";
  return "ok";
}

export const BUDGET_LEVEL_TONES: Record<BudgetLevel, BadgeTone> = {
  ok: "success",
  warning: "warning",
  over: "danger",
};

/** Kolor wypełnienia paska wykonania (klasy Tailwind z tokenów). */
export const BUDGET_LEVEL_FILL: Record<BudgetLevel, string> = {
  ok: "bg-accent",
  warning: "bg-warning",
  over: "bg-danger",
};

/** Procent z groszy jak na serwerze (zaokrąglony w dół); budżet zawsze jest dodatni, a przy przewadze korekt to 0. */
export function percentOf(part: number, whole: number): number {
  if (whole <= 0 || part <= 0) return 0;
  return Math.floor((part * 100) / whole);
}

/** „1 wydatek”, „3 wydatki”, „5 wydatków” (polska odmiana liczebnika). */
export function expensesCountLabel(count: number): string {
  const lastTwo = count % 100;
  const last = count % 10;
  if (count === 1) return "1 wydatek";
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return `${count} wydatki`;
  return `${count} wydatków`;
}
