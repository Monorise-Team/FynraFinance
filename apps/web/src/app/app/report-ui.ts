import type { Capabilities } from "@fynrafinance/client";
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

/** Czy osoba widzi „Raporty”: sumy (`reports.read`) albo sam eksport dla biura (`entries.manage`). */
export function canSeeReports(capabilities: Capabilities): boolean {
  return capabilities.readReports || capabilities.manageEntries;
}

/** Miesiąc `RRRR-MM` po polsku, np. „grudzień 2026”. */
export function monthLabel(month: string): string {
  const index = Number(month.slice(5, 7)) - 1;
  return `${MONTH_NAMES[index] ?? month} ${month.slice(0, 4)}`;
}

/** Krótka nazwa miesiąca na wykres, np. „gru”. */
export function shortMonthLabel(month: string): string {
  const name = MONTH_NAMES[Number(month.slice(5, 7)) - 1];
  return name ? name.slice(0, 3) : month;
}

/** Miesiąc `RRRR-MM` przesunięty o `offset` miesięcy. */
export function shiftMonth(month: string, offset: number): string {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7)) - 1 + offset;
  const date = new Date(Date.UTC(year, index, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Miesiące do eksportu dla biura: od bieżącego dwa lata wstecz, najnowsze pierwsze. Domyślny jest poprzedni
 * miesiąc, bo biuro zamyka zwykle miesiąc, który właśnie minął.
 */
export function exportMonthOptions(today: string = todayInPoland()): { months: string[]; defaultMonth: string } {
  const current = today.slice(0, 7);
  const months = Array.from({ length: 25 }, (_, index) => shiftMonth(current, -index));
  return { months, defaultMonth: shiftMonth(current, -1) };
}

/** Udział w procentach do szerokości paska (0–100), bez dzielenia przez zero. */
export function shareWidth(part: number, whole: number): number {
  if (whole <= 0 || part <= 0) return 0;
  return Math.min(100, (part / whole) * 100);
}

/** „1 pozycja”, „3 pozycje”, „5 pozycji” (polska odmiana liczebnika). */
export function itemsCountLabel(count: number): string {
  const lastTwo = count % 100;
  const last = count % 10;
  if (count === 1) return "1 pozycja";
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return `${count} pozycje`;
  return `${count} pozycji`;
}
