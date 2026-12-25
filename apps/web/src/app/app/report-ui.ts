import type {
  Capabilities,
  LaborCostMonthRow,
  LaborCostProjectKind,
  LaborCostProjectRow,
  LaborCostUnitRow,
} from "@fynrafinance/client";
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

/** Rodzaj wiersza w rentowności projektów. Małych projektów HiraHR nie podaje osobno (ADR-0128). */
export const LABOR_COST_PROJECT_LABELS: Readonly<Record<LaborCostProjectKind, string>> = {
  PROJECT: "Projekt",
  OTHER_PROJECTS: "Inne projekty",
  OUTSIDE_PROJECTS: "Poza projektami",
};

export function laborCostProjectName(row: Pick<LaborCostProjectRow, "kind" | "projectName">): string {
  if (row.kind !== "PROJECT") return LABOR_COST_PROJECT_LABELS[row.kind];
  return row.projectName ?? "Nieznany projekt";
}

export function laborCostUnitName(row: Pick<LaborCostUnitRow, "unitId" | "unitName">): string {
  return row.unitId === null ? "Cała firma, bez jednostki" : (row.unitName ?? "Jednostka");
}

/** „1 osoba”, „3 osoby”, „12 osób”. */
export function peopleCountLabel(count: number): string {
  const lastTwo = count % 100;
  const last = count % 10;
  if (count === 1) return "1 osoba";
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return `${count} osoby`;
  return `${count} osób`;
}

/** Stan miesiąca w raporcie, np. „12 osób. Bez 2 osób, brakuje danych.” Sumy z HiraHR dotyczą całej firmy. */
export function laborCostMonthNote(received: LaborCostMonthRow["received"]): string {
  if (!received) return "Kadry nie przekazały jeszcze sum z HiraHR";
  const missing =
    received.missingCount > 0
      ? ` Bez ${received.missingCount} ${received.missingCount === 1 ? "osoby" : "osób"}, brakuje danych.`
      : "";
  return `${peopleCountLabel(received.employeeCount)}.${missing}`;
}

/** Dopiski przy projekcie: czas pracy, niepełny okres i połączone małe projekty. */
export function laborCostProjectNotes(row: LaborCostProjectRow, receivedMonths: number): string[] {
  const notes: string[] = [];
  if (row.laborMinutes) notes.push(`${Math.round(row.laborMinutes / 60)} godz. pracy`);
  if (row.laborCostMonths > 0 && row.laborCostMonths < receivedMonths) {
    notes.push(`koszt pracy za ${row.laborCostMonths} z ${receivedMonths} miesięcy`);
  }
  if (row.includesSmaller) notes.push("w tym mniejsze projekty");
  return notes;
}
