import { cn } from "@monorise-team/ui";
import type { ReactNode } from "react";
import { formatMoney } from "../expense-ui";

/** Kolor wyniku: dodatni na zielono, ujemny na czerwono. */
export function resultClass(amount: number): string {
  if (amount > 0) return "text-success";
  if (amount < 0) return "text-danger";
  return "text-text-secondary";
}

export function Tile({ label, value, tone }: { label: string; value: string; tone?: "success" | "danger" }) {
  return (
    <div className="flex flex-col justify-between gap-1 rounded-control border border-border-primary px-4 py-3">
      <span className="text-xs tracking-wide text-text-tertiary uppercase">{label}</span>
      <span
        className={cn(
          "text-lg font-semibold tabular-nums",
          tone === "success" ? "text-success" : tone === "danger" ? "text-danger" : "text-text-primary",
        )}
      >
        {value}
      </span>
    </div>
  );
}

/** Kafelek z wynikiem: znak plus przy dodatnim i kolor. */
export function ResultTile({ label, amount }: { label: string; amount: number }) {
  return (
    <Tile
      label={label}
      value={`${amount > 0 ? "+" : ""}${formatMoney(amount)}`}
      tone={amount === 0 ? undefined : amount > 0 ? "success" : "danger"}
    />
  );
}

/** Tabela raportu: pierwsza kolumna z nazwą, pozostałe z kwotami; w wąskim oknie przewija się w bok. */
export function AmountTable({
  caption,
  firstColumn,
  columns,
  className = "min-w-[32rem]",
  children,
}: {
  caption: string;
  firstColumn: string;
  columns: readonly string[];
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className="-mx-2 overflow-x-auto">
      <table className={cn("w-full text-sm", className)}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="text-left text-xs tracking-wide text-text-tertiary uppercase">
            <th scope="col" className="px-2 py-1.5 font-medium">
              {firstColumn}
            </th>
            {columns.map((column) => (
              <th key={column} scope="col" className="px-2 py-1.5 text-right font-medium">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** Nazwa wiersza z dopiskami pod spodem; `depth` wcina zespoły pod jednostką. */
export function NameCell({
  name,
  depth = 0,
  notes = [],
}: {
  name: string;
  depth?: number;
  notes?: readonly (string | null)[];
}) {
  return (
    <th
      scope="row"
      className="px-2 py-2 text-left font-normal text-text-primary"
      style={{ paddingLeft: `${0.5 + depth}rem` }}
    >
      <span className="flex flex-col">
        <span className={depth === 0 ? "font-medium" : undefined}>{name}</span>
        {notes
          .filter((note) => note !== null)
          .map((note) => (
            <span key={note} className="text-xs text-text-tertiary">
              {note}
            </span>
          ))}
      </span>
    </th>
  );
}

/** Kwota w złotych; `null` to kreska, czyli brak osobnej sumy. */
export function AmountCell({ amount, result = false }: { amount: number | null; result?: boolean }) {
  return (
    <td
      className={cn(
        "px-2 py-2 text-right whitespace-nowrap tabular-nums",
        amount === null ? "text-text-tertiary" : result ? ["font-medium", resultClass(amount)] : "text-text-primary",
      )}
    >
      {amount === null ? (
        <>
          <span aria-hidden>—</span>
          <span className="sr-only">brak osobnej sumy</span>
        </>
      ) : (
        formatMoney(amount)
      )}
    </td>
  );
}
