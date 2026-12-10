"use client";

import {
  SUPPORTED_CURRENCIES,
  VAT_RATES,
  type Currency,
  type ExpenseLine,
  type ExpenseLineInput,
  type VatRate,
} from "@fynrafinance/client";
import { Button, Select, TextField } from "@monorise-team/ui";
import { RotateCcw } from "lucide-react";
import {
  VAT_RATE_LABELS,
  computeVatMinor,
  formatMoney,
  minorToInput,
  parseMoneyInput,
  vatRateHasAmount,
} from "../expense-ui";

/** Pola kwot formularza: waluta, netto, stawka VAT i VAT (wpisany ręcznie albo wyliczony). */
export interface AmountState {
  currency: Currency;
  net: string;
  vatRate: VatRate;
  vat: string;
  vatTouched: boolean;
}

/** Stan pól kwot z zapisanej pozycji (albo pusty dla nowego dokumentu). */
export function amountStateFrom(currency: Currency | undefined, line: ExpenseLine | undefined): AmountState {
  return {
    currency: currency ?? "PLN",
    net: minorToInput(line?.netAmount ?? null),
    vatRate: line?.vatRate ?? "23",
    vat: minorToInput(line?.vatAmount),
    vatTouched: line ? line.vatAmount !== computeVatMinor(line.netAmount, line.vatRate) : false,
  };
}

export interface ComputedAmounts {
  /** Netto w groszach; `null` dla pustego pola, `NaN` dla błędnej kwoty. */
  netMinor: number | null;
  autoVat: number | null;
  vatMinor: number | null;
  grossMinor: number | null;
  rateHasAmount: boolean;
  netError: string | undefined;
  vatError: string | undefined;
}

/** Kwoty w groszach z pól formularza, z VAT wyliczonym jak na serwerze. */
export function computeAmounts(state: AmountState): ComputedAmounts {
  const netMinor = parseMoneyInput(state.net);
  const rateHasAmount = vatRateHasAmount(state.vatRate);
  const autoVat = netMinor !== null && !Number.isNaN(netMinor) ? computeVatMinor(netMinor, state.vatRate) : null;
  const vatMinor = !rateHasAmount ? 0 : state.vatTouched ? parseMoneyInput(state.vat) : autoVat;
  const grossMinor =
    netMinor !== null && !Number.isNaN(netMinor) && vatMinor !== null && !Number.isNaN(vatMinor)
      ? netMinor + vatMinor
      : null;
  return {
    netMinor,
    autoVat,
    vatMinor,
    grossMinor,
    rateHasAmount,
    netError: netMinor !== null && Number.isNaN(netMinor) ? "Wpisz kwotę, np. 120,50" : undefined,
    vatError: vatMinor !== null && Number.isNaN(vatMinor) ? "Wpisz kwotę, np. 27,72" : undefined,
  };
}

/**
 * Pozycja do wysłania na serwer: `null`, gdy netto jest puste, albo komunikat błędu.
 * Kwota brutto musi być większa od zera.
 */
export function amountLineInput(state: AmountState): ExpenseLineInput | null | string {
  const amounts = computeAmounts(state);
  if (amounts.netError || amounts.vatError) return "Popraw kwoty w formularzu.";
  if (amounts.netMinor === null) return null;
  if (amounts.grossMinor === null || amounts.grossMinor <= 0) return "Kwota brutto musi być większa od zera.";
  return { description: null, netAmount: amounts.netMinor, vatRate: state.vatRate, vatAmount: amounts.vatMinor ?? 0 };
}

/**
 * Sekcja „Kwoty”: waluta, netto, stawka i VAT, który liczy się sam, dopóki osoba nie wpisze innej
 * kwoty z dokumentu, oraz brutto. `hint` to dodatkowe zdanie pod polami (np. o kursie NBP).
 */
export function AmountFields({
  value,
  onChange,
  hint,
}: {
  value: AmountState;
  onChange: (update: (previous: AmountState) => AmountState) => void;
  hint?: string;
}) {
  const amounts = computeAmounts(value);
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 text-sm font-medium text-text-primary">Kwoty</legend>
      <div className="grid gap-3 sm:grid-cols-[5.5rem_1fr_14rem_1fr]">
        <Select
          label="Waluta"
          value={value.currency}
          onChange={(event) => {
            const currency = event.target.value as Currency;
            onChange((previous) => ({ ...previous, currency }));
          }}
        >
          {SUPPORTED_CURRENCIES.map((currency) => (
            <option key={currency} value={currency}>
              {currency}
            </option>
          ))}
        </Select>
        <TextField
          label="Netto"
          inputMode="decimal"
          placeholder="0,00"
          value={value.net}
          error={amounts.netError}
          onChange={(event) => {
            const net = event.target.value;
            onChange((previous) => ({ ...previous, net }));
          }}
        />
        <Select
          label="Stawka VAT"
          value={value.vatRate}
          onChange={(event) => {
            const vatRate = event.target.value as VatRate;
            onChange((previous) => ({ ...previous, vatRate }));
          }}
        >
          {VAT_RATES.map((rate) => (
            <option key={rate} value={rate}>
              {VAT_RATE_LABELS[rate]}
            </option>
          ))}
        </Select>
        <TextField
          label="VAT"
          inputMode="decimal"
          placeholder="0,00"
          disabled={!amounts.rateHasAmount}
          value={!amounts.rateHasAmount ? "0,00" : value.vatTouched ? value.vat : minorToInput(amounts.autoVat)}
          error={amounts.vatError}
          onChange={(event) => {
            const vat = event.target.value;
            onChange((previous) => ({ ...previous, vat, vatTouched: true }));
          }}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-text-secondary">
          Brutto:{" "}
          <span className="font-semibold text-text-primary tabular-nums">
            {amounts.grossMinor === null ? "—" : formatMoney(amounts.grossMinor, value.currency)}
          </span>
        </p>
        {amounts.rateHasAmount && value.vatTouched ? (
          <Button
            variant="ghost"
            size="xs"
            icon={<RotateCcw aria-hidden />}
            onClick={() => onChange((previous) => ({ ...previous, vat: "", vatTouched: false }))}
          >
            Przelicz VAT
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-text-tertiary">
        VAT liczy się sam z kwoty netto i stawki. Jeśli na dokumencie jest inna kwota, popraw ją w polu VAT.
        {hint ? ` ${hint}` : ""}
      </p>
    </fieldset>
  );
}
