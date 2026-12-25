import { MAX_EXPENSE_AMOUNT, type VatRate } from "@fynrafinance/contracts";
import { Prisma, type VatRate as DbVatRate } from "@fynrafinance/db";

/** Błąd walidacji kwot, stawek VAT, NIP-u lub kursu waluty w czystej warstwie obliczeń. */
export class ExpenseMathError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = "ExpenseMathError";
  }
}

export const VAT_RATE_TO_DB: Readonly<Record<VatRate, DbVatRate>> = {
  "23": "RATE_23",
  "8": "RATE_8",
  "5": "RATE_5",
  "0": "RATE_0",
  zw: "EXEMPT",
  np: "NOT_SUBJECT",
  oo: "REVERSE_CHARGE",
};

export const DB_TO_VAT_RATE: Readonly<Record<DbVatRate, VatRate>> = {
  RATE_23: "23",
  RATE_8: "8",
  RATE_5: "5",
  RATE_0: "0",
  EXEMPT: "zw",
  NOT_SUBJECT: "np",
  REVERSE_CHARGE: "oo",
};

const VAT_RATE_FACTOR: Readonly<Partial<Record<VatRate, string>>> = {
  "23": "0.23",
  "8": "0.08",
  "5": "0.05",
};

export interface ComputedLineAmounts {
  readonly netAmount: number;
  readonly vatRate: VatRate;
  readonly vatAmount: number;
  readonly grossAmount: number;
}

/**
 * Wylicza kwoty netto, VAT i brutto pozycji wydatku w najmniejszej jednostce waluty (grosze/centy).
 * - Dla stawek 23%, 8%, 5% przy braku `vatAmount` liczy `round-half-up(netto * stawka)`.
 * - Dla stawek 0%, zw, np, oo wymaga `vatAmount === 0` (lub pominiętego) i ustawia 0.
 * - Weryfikuje `brutto = netto + VAT`, `brutto > 0` oraz limit poniżej `10^14`.
 */
export function computeLineAmounts(input: {
  readonly netAmount: number;
  readonly vatRate: VatRate;
  readonly vatAmount?: number;
}): ComputedLineAmounts {
  if (!Number.isSafeInteger(input.netAmount) || input.netAmount < 0 || input.netAmount > MAX_EXPENSE_AMOUNT) {
    throw new ExpenseMathError("lines.0.netAmount", "Kwota netto musi być nieujemną liczbą całkowitą");
  }

  const factor = VAT_RATE_FACTOR[input.vatRate];
  let vatAmount: number;

  if (factor === undefined) {
    if (input.vatAmount !== undefined && input.vatAmount !== 0) {
      throw new ExpenseMathError("lines.0.vatAmount", "Dla tej stawki VAT kwota podatku musi wynosić 0");
    }
    vatAmount = 0;
  } else if (input.vatAmount !== undefined) {
    if (!Number.isSafeInteger(input.vatAmount) || input.vatAmount < 0 || input.vatAmount > MAX_EXPENSE_AMOUNT) {
      throw new ExpenseMathError("lines.0.vatAmount", "Kwota VAT musi być nieujemną liczbą całkowitą");
    }
    vatAmount = input.vatAmount;
  } else {
    vatAmount = new Prisma.Decimal(input.netAmount)
      .mul(factor)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
      .toNumber();
  }

  const grossAmount = input.netAmount + vatAmount;
  if (!Number.isSafeInteger(grossAmount) || grossAmount <= 0 || grossAmount > MAX_EXPENSE_AMOUNT) {
    throw new ExpenseMathError("lines.0", "Kwota brutto pozycji musi być większa od zera i mniejsza niż 10^14 groszy");
  }

  return {
    netAmount: input.netAmount,
    vatRate: input.vatRate,
    vatAmount,
    grossAmount,
  };
}

export interface ComputedPlnAmounts {
  readonly netAmountPln: number;
  readonly vatAmountPln: number;
  readonly grossAmountPln: number;
}

/**
 * Przelicza pozycję walutową na grosze w PLN przez `Prisma.Decimal` z zaokrągleniem `ROUND_HALF_UP`.
 * Brutto w PLN jest zawsze sumą `netto_pln + vat_pln`. W korekcie faktury za Monorise kwoty mogą być ujemne (ADR-0127),
 * a zaokrąglenie jest wtedy symetryczne, więc korekta całej faktury daje dokładnie jej kwotę z minusem.
 */
export function computePlnAmounts(
  line: { readonly netAmount: number; readonly vatAmount: number },
  rate: Prisma.Decimal | string | number,
): ComputedPlnAmounts {
  const rateDecimal = rate instanceof Prisma.Decimal ? rate : new Prisma.Decimal(String(rate));
  const netAmountPln = new Prisma.Decimal(line.netAmount)
    .mul(rateDecimal)
    .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();
  const vatAmountPln = new Prisma.Decimal(line.vatAmount)
    .mul(rateDecimal)
    .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();
  const grossAmountPln = netAmountPln + vatAmountPln;

  const lostAmount = line.netAmount + line.vatAmount > 0 && grossAmountPln <= 0;
  if (!Number.isSafeInteger(grossAmountPln) || lostAmount || Math.abs(grossAmountPln) > MAX_EXPENSE_AMOUNT) {
    throw new ExpenseMathError(
      "rate",
      "Przeliczona kwota brutto w PLN musi być większa od zera i mniejsza niż 10^14 groszy",
    );
  }

  return { netAmountPln, vatAmountPln, grossAmountPln };
}

/** Waliduje i zamienia ręczny kurs waluty na `Prisma.Decimal` (do 8 miejsc po przecinku, > 0, < 10^6). */
export function parseManualRate(raw: string | number): Prisma.Decimal {
  const text = typeof raw === "number" ? String(raw) : raw.trim();
  if (!/^\d{1,6}(\.\d{1,8})?$/.test(text)) {
    throw new ExpenseMathError("rate", "Kurs musi być dodatnią liczbą (maks. 8 miejsc po przecinku)");
  }
  const decimal = new Prisma.Decimal(text);
  if (decimal.lte(0) || decimal.gte(1_000_000)) {
    throw new ExpenseMathError("rate", "Kurs musi być większy od zera i mniejszy niż 1 000 000");
  }
  return decimal;
}

/** Formatuje kurs po polsku (przecinek, minimum 4 miejsca po przecinku), np. `"4,2954"`, `"4,3000"`. */
export function formatRatePl(rate: Prisma.Decimal | string): string {
  const decimal = rate instanceof Prisma.Decimal ? rate : new Prisma.Decimal(rate);
  const raw = decimal.toFixed();
  const [intPart, fracPart = ""] = raw.split(".");
  const paddedFrac = fracPart.length >= 4 ? fracPart : fracPart.padEnd(4, "0");
  return `${intPart},${paddedFrac}`;
}

/**
 * Normalizuje NIP / europejski numer VAT: usuwa spacje i myślniki, zamienia na wielkie litery.
 * Puste wartości zamienia na `null`; sprawdza format `[A-Z0-9]{2,20}` zgodny z bazą.
 */
export function normalizeMerchantTaxId(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const normalized = raw.replace(/[\s-]+/g, "").toUpperCase();
  if (!normalized) return null;
  if (!/^[A-Z0-9]{2,20}$/.test(normalized)) {
    throw new ExpenseMathError("merchantTaxId", "NIP lub numer VAT musi mieć od 2 do 20 liter i cyfr");
  }
  return normalized;
}

export function normalizeOptionalText(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseDateOnly(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00.000Z`);
}

export function formatDateOnly(date: Date | null): string | null {
  if (!date) return null;
  return date.toISOString().slice(0, 10);
}

/** Wyznacza okno dat dla zapytania o kurs NBP: `[D - 10 dni, D - 1 dzień]` w `YYYY-MM-DD`. */
export function nbpDateWindow(documentDate: string): { readonly from: string; readonly to: string } {
  const base = parseDateOnly(documentDate).getTime();
  const dayMs = 24 * 60 * 60 * 1000;
  const from = new Date(base - 10 * dayMs).toISOString().slice(0, 10);
  const to = new Date(base - dayMs).toISOString().slice(0, 10);
  return { from, to };
}

/** Wyznacza półotwarty przedział dat `[pierwszy dzień miesiąca, pierwszy dzień kolejnego miesiąca)` dla filtra `YYYY-MM`. */
export function monthDateRange(yearMonth: string): { readonly start: Date; readonly end: Date } {
  const [yearStr, monthStr] = yearMonth.split("-");
  const year = Number(yearStr);
  const monthIndex = Number(monthStr) - 1;
  return {
    start: new Date(Date.UTC(year, monthIndex, 1)),
    end: new Date(Date.UTC(year, monthIndex + 1, 1)),
  };
}
