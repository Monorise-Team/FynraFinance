/**
 * Okresy budżetów FynraFinance (miesiąc, kwartał, rok) na datach `RRRR-MM-DD` w UTC.
 */
import type { BudgetPeriod } from "@fynrafinance/contracts";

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
const MONTHS_IN_PERIOD: Readonly<Record<BudgetPeriod, number>> = { MONTH: 1, QUARTER: 3, YEAR: 12 };

function parts(date: string): { year: number; month: number; day: number } {
  const [year, month, day] = date.split("-").map(Number);
  return { year: year!, month: month!, day: day! };
}

function format(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Komunikat błędu, gdy `periodStart` nie jest pierwszym dniem okresu; `null`, gdy data jest poprawna. */
export function periodStartError(period: BudgetPeriod, periodStart: string): string | null {
  const { year, month, day } = parts(periodStart);
  if (year < 2000 || year > 2100) return "Rok budżetu musi być z zakresu 2000–2100";
  if (day !== 1) return "Okres budżetu zaczyna się pierwszego dnia miesiąca";
  if (period === "QUARTER" && (month - 1) % 3 !== 0) {
    return "Kwartał zaczyna się 1 stycznia, 1 kwietnia, 1 lipca albo 1 października";
  }
  if (period === "YEAR" && month !== 1) return "Rok budżetu zaczyna się 1 stycznia";
  return null;
}

/** Pierwszy dzień kolejnego okresu (koniec przedziału półotwartego). */
export function periodEndExclusive(period: BudgetPeriod, periodStart: string): string {
  const { year, month } = parts(periodStart);
  const next = new Date(Date.UTC(year, month - 1 + MONTHS_IN_PERIOD[period], 1));
  return format(next.getUTCFullYear(), next.getUTCMonth() + 1, 1);
}

/** Ostatni dzień okresu (włącznie). */
export function periodLastDay(period: BudgetPeriod, periodStart: string): string {
  const { year, month } = parts(periodStart);
  const last = new Date(Date.UTC(year, month - 1 + MONTHS_IN_PERIOD[period], 0));
  return format(last.getUTCFullYear(), last.getUTCMonth() + 1, last.getUTCDate());
}

/** Okres po polsku: „luty 2027”, „I kwartał 2027”, „rok 2027”. */
export function periodLabel(period: BudgetPeriod, periodStart: string): string {
  const { year, month } = parts(periodStart);
  if (period === "MONTH") return `${MONTH_NAMES[month - 1]} ${year}`;
  if (period === "QUARTER") return `${QUARTER_NAMES[Math.floor((month - 1) / 3)]} kwartał ${year}`;
  return `rok ${year}`;
}

/** Początki wszystkich miesięcy albo kwartałów roku z `periodStart` (dla `YEAR` tylko sam rok). */
export function periodStartsOfYear(period: BudgetPeriod, periodStart: string): string[] {
  const { year } = parts(periodStart);
  if (period === "YEAR") return [format(year, 1, 1)];
  const step = MONTHS_IN_PERIOD[period];
  const starts: string[] = [];
  for (let month = 1; month <= 12; month += step) starts.push(format(year, month, 1));
  return starts;
}

/** Początki miesiąca, kwartału i roku zawierających datę dokumentu. */
export function periodStartsContaining(date: string): Readonly<Record<BudgetPeriod, string>> {
  const { year, month } = parts(date);
  return {
    MONTH: format(year, month, 1),
    QUARTER: format(year, month - ((month - 1) % 3), 1),
    YEAR: format(year, 1, 1),
  };
}

/** Wykorzystanie w procentach, zaokrąglone w dół (dokładnie, na liczbach całkowitych). Przy przewadze korekt 0. */
export function usedPercent(spentAmount: number, amount: number): number {
  if (amount <= 0 || spentAmount <= 0) return 0;
  return Number((BigInt(spentAmount) * 100n) / BigInt(amount));
}

/** Czy wykonanie osiągnęło próg (np. 80 albo 100 procent) kwoty budżetu. */
export function thresholdReached(spentAmount: number, amount: number, threshold: number): boolean {
  return BigInt(spentAmount) * 100n >= BigInt(amount) * BigInt(threshold);
}
