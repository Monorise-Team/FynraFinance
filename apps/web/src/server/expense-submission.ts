import "server-only";
import type { Currency } from "@fynrafinance/contracts";
import type { PrismaClient } from "@fynrafinance/db";
import { computePlnAmounts, parseDateOnly } from "./expense-math";
import type { SubmitExpenseStoreInput } from "./expenses-store";
import { fetchNbpRateForDocument } from "./nbp-rates";

/**
 * Kurs waluty i kwoty pozycji w złotych przy złożeniu wydatku. Dla waluty obcej bierze średni kurs NBP z ostatniego
 * dnia roboczego przed dokumentem, a gdy NBP nie odpowiada, zostawia kurs do wpisania przez księgowość.
 * Z tych samych zasad korzysta wydatek osoby i faktura za Monorise dodana przez serwer.
 */
export async function prepareSubmission(
  db: PrismaClient,
  expense: {
    readonly currency: Currency;
    readonly documentDate: string;
    readonly lines: readonly {
      readonly id: string;
      readonly netAmount: number;
      readonly vatAmount: number;
      readonly grossAmount: number;
    }[];
  },
): Promise<SubmitExpenseStoreInput> {
  const withoutRate = { exchangeRate: null, exchangeRateDate: null, exchangeRateTable: null, exchangeRateSource: null };
  if (expense.currency === "PLN") {
    return {
      ...withoutRate,
      linePlnUpdates: expense.lines.map((line) => ({
        lineId: line.id,
        netAmountPln: line.netAmount,
        vatAmountPln: line.vatAmount,
        grossAmountPln: line.grossAmount,
      })),
    };
  }
  const nbpRate = await fetchNbpRateForDocument(db, expense.currency, expense.documentDate);
  if (!nbpRate) {
    return {
      ...withoutRate,
      linePlnUpdates: expense.lines.map((line) => ({
        lineId: line.id,
        netAmountPln: null,
        vatAmountPln: null,
        grossAmountPln: null,
      })),
    };
  }
  return {
    exchangeRate: nbpRate.rate,
    exchangeRateDate: parseDateOnly(nbpRate.date),
    exchangeRateTable: nbpRate.tableNumber,
    exchangeRateSource: "NBP",
    linePlnUpdates: expense.lines.map((line) => ({ lineId: line.id, ...computePlnAmounts(line, nbpRate.rate) })),
  };
}
