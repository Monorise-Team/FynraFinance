import "server-only";
import { Prisma, type PrismaClient } from "@fynrafinance/db";
import { z } from "zod";
import { config } from "./config";
import { nbpDateWindow, parseDateOnly } from "./expense-math";

const NBP_TIMEOUT_MS = 5_000;

const NbpTableResponseSchema = z.object({
  table: z.string(),
  code: z.string(),
  rates: z.array(
    z.object({
      no: z.string().min(1).max(32),
      effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      mid: z.number().positive().finite(),
    }),
  ),
});

export interface NbpRateResult {
  readonly rate: Prisma.Decimal;
  readonly date: string;
  readonly tableNumber: string;
}

/**
 * Pobiera średni kurs NBP (tabela A) z ostatniego dnia roboczego przed dniem dokumentu `documentDate`.
 * - Dla `PLN` zawsze zwraca `null`.
 * - Korzysta z pamięci `exchange_rates` wyłącznie wtedy, gdy istnieje wpis dla dokładnie `D - 1`.
 * - W przeciwnym razie pyta `GET {FYNRAFINANCE_NBP_API_URL}/api/exchangerates/rates/A/{code}/{D-10}/{D-1}/?format=json`
 *   z limitem czasu 5 s, zapisuje wszystkie zwrócone kursy (`skipDuplicates: true`) i wybiera najnowszy.
 * - Błąd sieci, timeout lub 404 z NBP zwraca `null` (wydatek trafia do złożenia z pustym kursem do wpisania ręcznie).
 */
export async function fetchNbpRateForDocument(
  db: PrismaClient,
  currency: string,
  documentDate: string,
  options: { readonly fetch?: typeof globalThis.fetch; readonly baseUrl?: string } = {},
): Promise<NbpRateResult | null> {
  if (currency === "PLN") return null;

  const { from, to } = nbpDateWindow(documentDate);
  const exactPrevious = await db.exchangeRate.findUnique({
    where: {
      currency_effectiveDate: {
        currency,
        effectiveDate: parseDateOnly(to),
      },
    },
  });
  if (exactPrevious) {
    return {
      rate: exactPrevious.rate,
      date: to,
      tableNumber: exactPrevious.tableNumber,
    };
  }

  const baseUrl = (options.baseUrl ?? config.nbpApiUrl).replace(/\/+$/, "");
  const fetchFn = options.fetch ?? globalThis.fetch;
  const url = `${baseUrl}/api/exchangerates/rates/A/${encodeURIComponent(currency)}/${from}/${to}/?format=json`;

  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(NBP_TIMEOUT_MS),
    });
  } catch (error) {
    console.warn(
      `[fynrafinance.nbp] Nie udało się połączyć z API NBP (${error instanceof Error ? error.name : "błąd"})`,
    );
    return null;
  }

  if (!response.ok) {
    return null;
  }

  let rawJson: unknown;
  try {
    rawJson = await response.json();
  } catch {
    return null;
  }

  const parsed = NbpTableResponseSchema.safeParse(rawJson);
  if (!parsed.success) {
    return null;
  }

  const candidates = parsed.data.rates
    .filter((entry) => entry.effectiveDate < documentDate)
    .map((entry) => ({
      tableNumber: entry.no,
      effectiveDate: entry.effectiveDate,
      rate: new Prisma.Decimal(String(entry.mid)),
    }));

  if (candidates.length === 0) {
    return null;
  }

  await db.exchangeRate.createMany({
    data: candidates.map((entry) => ({
      currency,
      effectiveDate: parseDateOnly(entry.effectiveDate),
      rate: entry.rate,
      tableNumber: entry.tableNumber,
    })),
    skipDuplicates: true,
  });

  candidates.sort((a, b) => (a.effectiveDate < b.effectiveDate ? 1 : a.effectiveDate > b.effectiveDate ? -1 : 0));
  const newest = candidates[0]!;
  return {
    rate: newest.rate,
    date: newest.effectiveDate,
    tableNumber: newest.tableNumber,
  };
}
