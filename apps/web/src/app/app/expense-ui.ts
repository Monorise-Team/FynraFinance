import {
  ApiError,
  type Currency,
  type ExpenseEventType,
  type ExpenseListItem,
  type ExpenseStatus,
  type VatRate,
} from "@fynrafinance/client";
import type { BadgeTone } from "@monorise-team/ui";

/**
 * Błąd API po polsku dla interfejsu: komunikat serwera, a przy błędnych danych także szczegóły pól.
 * Brak połączenia i nieznane błędy dostają komunikat zapasowy.
 */
export function formatApiError(error: unknown, fallback = "Nie udało się wykonać operacji."): string {
  if (error instanceof ApiError) {
    if (error.status === 422) {
      const details = error.details.map((detail) => detail.message).filter(Boolean);
      if (details.length > 0) return `${error.message}: ${details.join(", ")}.`;
    }
    if (error.status === 0) return "Brak połączenia z serwerem FynraFinance.";
    return error.message || fallback;
  }
  return fallback;
}

export const EXPENSE_STATUS_LABELS: Record<ExpenseStatus, string> = {
  DRAFT: "Szkic",
  SUBMITTED: "Do akceptacji",
  APPROVED: "Zaakceptowany",
  REJECTED: "Odrzucony",
  SETTLED: "Rozliczony",
};

export const EXPENSE_STATUS_TONES: Record<ExpenseStatus, BadgeTone> = {
  DRAFT: "neutral",
  SUBMITTED: "warning",
  APPROVED: "accent",
  REJECTED: "danger",
  SETTLED: "success",
};

/** Stan wydatku do plakietki; szkic faktury za Monorise to „Do uzupełnienia” (ADR-0127). */
export function expenseStatusBadge(expense: Pick<ExpenseListItem, "source" | "status">): {
  label: string;
  tone: BadgeTone;
} {
  if (expense.source === "MONORISE" && expense.status === "DRAFT") return { label: "Do uzupełnienia", tone: "warning" };
  return { label: EXPENSE_STATUS_LABELS[expense.status], tone: EXPENSE_STATUS_TONES[expense.status] };
}

export const EXPENSE_EVENT_LABELS: Record<ExpenseEventType, string> = {
  CREATED: "Utworzenie",
  SUBMITTED: "Złożenie do akceptacji",
  WITHDRAWN: "Wycofanie",
  APPROVED: "Akceptacja",
  REJECTED: "Odrzucenie",
  SETTLED: "Rozliczenie",
  RATE_CHANGED: "Zmiana kursu",
};

export const VAT_RATE_LABELS: Record<VatRate, string> = {
  "23": "23%",
  "8": "8%",
  "5": "5%",
  "0": "0%",
  zw: "zw. (zwolniony)",
  np: "np. (nie podlega)",
  oo: "oo. (odwrotne obciążenie)",
};

const VAT_RATE_PERCENT: Partial<Record<VatRate, number>> = { "23": 23, "8": 8, "5": 5 };

/** Czy stawka ma kwotę podatku (23%, 8%, 5%); pozostałe mają VAT równy 0. */
export function vatRateHasAmount(rate: VatRate): boolean {
  return VAT_RATE_PERCENT[rate] !== undefined;
}

/** VAT z kwoty netto w groszach, zaokrąglony jak na serwerze (połówki w górę). */
export function computeVatMinor(netMinor: number, rate: VatRate): number {
  const percent = VAT_RATE_PERCENT[rate];
  if (percent === undefined) return 0;
  return Math.floor((netMinor * percent + 50) / 100);
}

/** Kwota z groszy jako tekst z walutą, np. `1 234,56 zł` albo `12,00 €`. */
export function formatMoney(amountMinor: number | null | undefined, currency: Currency | "PLN" = "PLN"): string {
  if (amountMinor === null || amountMinor === undefined) return "—";
  return new Intl.NumberFormat("pl-PL", { style: "currency", currency }).format(amountMinor / 100);
}

/** Kwota z groszy do pola formularza, np. `1234,56`. Brak kwoty daje pusty tekst. */
export function minorToInput(amountMinor: number | null | undefined): string {
  if (amountMinor === null || amountMinor === undefined) return "";
  const whole = Math.trunc(amountMinor / 100);
  const fraction = String(amountMinor % 100).padStart(2, "0");
  return `${whole},${fraction}`;
}

/**
 * Tekst z pola kwoty na grosze: akceptuje `1234`, `1234,5`, `1 234,56` i `1234.56`.
 * Zwraca `null` dla pustego pola, a `NaN` dla niepoprawnej kwoty.
 */
export function parseMoneyInput(value: string): number | null {
  const normalized = value.replace(/\s/g, "").replace(",", ".");
  if (normalized === "") return null;
  if (!/^\d{1,12}(\.\d{0,2})?$/.test(normalized)) return Number.NaN;
  const [whole = "0", fraction = ""] = normalized.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

/** Data `RRRR-MM-DD` po polsku, np. `7.12.2026`. */
export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const [year, month, day] = value.slice(0, 10).split("-");
  if (!year || !month || !day) return value;
  return `${Number(day)}.${Number(month)}.${year}`;
}

/** Data i godzina zdarzenia w strefie Polski, np. `7.12.2026, 14:05`. */
export function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("pl-PL", {
    timeZone: "Europe/Warsaw",
    day: "numeric",
    month: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/** Bieżąca data w Polsce jako `RRRR-MM-DD`. */
export function todayInPoland(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Rozmiar pliku po polsku, np. `340 KB` albo `2,4 MB`. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toLocaleString("pl-PL", { maximumFractionDigits: 1 })} MB`;
}

/**
 * Jednostki w kolejności drzewa (rodzic przed dziećmi, rodzeństwo alfabetycznie) z głębokością,
 * np. Acme → Kraków → Zespół sprzedaży. Jednostki z nieznanym rodzicem trafiają na najwyższy poziom.
 */
export function orderUnitsAsTree<T extends { id: string; name: string; parentId: string | null }>(
  units: readonly T[],
): { unit: T; depth: number }[] {
  const ids = new Set(units.map((unit) => unit.id));
  const children = new Map<string | null, T[]>();
  for (const unit of units) {
    const parent = unit.parentId && ids.has(unit.parentId) ? unit.parentId : null;
    const list = children.get(parent) ?? [];
    list.push(unit);
    children.set(parent, list);
  }
  const ordered: { unit: T; depth: number }[] = [];
  const visit = (parent: string | null, depth: number) => {
    const list = [...(children.get(parent) ?? [])].sort((a, b) => a.name.localeCompare(b.name, "pl"));
    for (const unit of list) {
      ordered.push({ unit, depth });
      visit(unit.id, depth + 1);
    }
  };
  visit(null, 0);
  return ordered;
}

/** Typy plików przyjmowane jako dokument wydatku (zdjęcie albo PDF). */
export const DOCUMENT_FILE_ACCEPT = "image/png,image/jpeg,image/webp,image/heic,application/pdf";

/** Czy dokument da się pokazać jako obrazek w przeglądarce (HEIC zwykle nie). */
export function isPreviewableImage(contentType: string): boolean {
  return contentType === "image/png" || contentType === "image/jpeg" || contentType === "image/webp";
}
