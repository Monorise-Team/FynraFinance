/**
 * Pliki CSV dla polskiego Excela i programów biur rachunkowych: UTF-8 ze znacznikiem BOM, średnik jako
 * separator, przecinek w kwotach, daty `RRRR-MM-DD`, wiersze zakończone CRLF.
 *
 * Moduł nie importuje `server-only`, żeby testy jednostkowe działały bez środowiska Next.js.
 */

export const CSV_SEPARATOR = ";";
const BOM = "﻿";
const NEEDS_QUOTES = /[";\r\n]|^\s|\s$/;
/** Znaki, od których Excel zaczyna formułę (ochrona przed wstrzyknięciem formuły z nazwy kontrahenta). */
const FORMULA_START = /^[=+\-@\t\r]/;

function quote(value: string): string {
  return NEEDS_QUOTES.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Tekst wpisany przez osobę (nazwa, opis, numer): z ochroną przed formułą i cudzysłowami w razie potrzeby. */
export function csvText(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return quote(safe);
}

/** Wartość wygenerowana przez FynraFinance (data, kod waluty, identyfikator): tylko cudzysłowy w razie potrzeby. */
export function csvValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  return quote(String(value));
}

function formatMinorUnits(minor: number | bigint, separator: "." | ","): string {
  const value = BigInt(minor);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const cents = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${abs / 100n}${separator}${cents}`;
}

/** Kwota w groszach jako tekst z przecinkiem, np. `123456` → `1234,56`, `-5` → `-0,05`; brak kwoty → pole puste. */
export function csvAmount(minor: number | bigint | null | undefined): string {
  if (minor === null || minor === undefined) return "";
  return formatMinorUnits(minor, ",");
}

/**
 * Kwota z najmniejszej jednostki waluty (grosze, centy) jako liczba w jednostce głównej bez dzielenia
 * zmiennoprzecinkowego, które daje artefakty typu `12.340000000000002`.
 */
export function minorToMajor(minor: number | bigint | null | undefined): number | null {
  if (minor === null || minor === undefined) return null;
  return Number(formatMinorUnits(minor, "."));
}

/** Cały plik CSV: nagłówek i wiersze (pola już przygotowane przez `csvText`, `csvValue` i `csvAmount`). */
export function csvDocument(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const lines = [header.map((name) => quote(name)).join(CSV_SEPARATOR)];
  for (const row of rows) lines.push(row.join(CSV_SEPARATOR));
  return `${BOM}${lines.join("\r\n")}\r\n`;
}
