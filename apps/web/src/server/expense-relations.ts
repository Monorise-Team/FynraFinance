import "server-only";
import type { Currency } from "@fynrafinance/contracts";
import type { Prisma, Tx } from "@fynrafinance/db";
import { formatDateOnly } from "./expense-math";
import type { RelatedExpenseRecord } from "./expenses-store";

/**
 * Powiązania wydatków jednej firmy (ADR-0127): korekta z fakturą, którą poprawia, i możliwe duplikaty. Działa
 * w transakcji z RLS firmy, a które z powiązanych wydatków osoba może zobaczyć, sprawdza serwis (`canSeeExpense`).
 */

/**
 * Możliwe duplikaty wskazanych wydatków: inny wydatek firmy z tym samym NIP (bez przedrostka PL) i numerem dokumentu,
 * gdy któremuś z nich brakuje numeru KSeF. Z dwoma różnymi numerami KSeF to na pewno dwie faktury. Liczy się wydatek
 * złożony, zaakceptowany, rozliczony albo faktura za Monorise; cudzego szkicu nie zgłaszamy, bo może jeszcze zniknąć.
 */
export async function findPossibleDuplicates(
  tx: Tx,
  organizationId: string,
  expenseIds: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const duplicates = new Map<string, string[]>();
  if (expenseIds.length === 0) return duplicates;
  const pairs = await tx.$queryRaw<{ id: string; duplicateId: string }[]>`
    SELECT e."id", o."id" AS "duplicateId"
    FROM "public"."expenses" e
    JOIN "public"."expenses" o
      ON o."organization_id" = e."organization_id"
      AND upper(regexp_replace(o."document_number", '\\s+', '', 'g')) = upper(regexp_replace(e."document_number", '\\s+', '', 'g'))
      AND regexp_replace(o."merchant_tax_id", '^PL', '') = regexp_replace(e."merchant_tax_id", '^PL', '')
      AND o."id" <> e."id"
    WHERE e."organization_id" = ${organizationId}::uuid
      AND e."id" = ANY(${[...expenseIds]}::uuid[])
      AND e."status" <> 'REJECTED'
      AND (e."ksef_number" IS NULL OR o."ksef_number" IS NULL)
      AND (o."status" IN ('SUBMITTED', 'APPROVED', 'SETTLED') OR o."source" = 'MONORISE')
    ORDER BY o."created_at", o."id"`;
  for (const { id, duplicateId } of pairs) {
    duplicates.set(id, [...(duplicates.get(id) ?? []), duplicateId]);
  }
  return duplicates;
}

const RELATED_SELECT = {
  id: true,
  source: true,
  accountId: true,
  unitId: true,
  status: true,
  documentNumber: true,
  documentDate: true,
  currency: true,
  monoriseInvoiceId: true,
  correctedInvoiceIds: true,
  lines: { select: { grossAmount: true } },
} satisfies Prisma.ExpenseSelect;

type RelatedRow = Prisma.ExpenseGetPayload<{ select: typeof RELATED_SELECT }>;

function toRelatedRecord(row: RelatedRow): RelatedExpenseRecord {
  return {
    id: row.id,
    source: row.source,
    accountId: row.accountId,
    unitId: row.unitId,
    status: row.status,
    documentNumber: row.documentNumber,
    documentDate: formatDateOnly(row.documentDate),
    currency: row.currency as Currency,
    grossAmount: row.lines.length > 0 ? row.lines.reduce((sum, line) => sum + Number(line.grossAmount), 0) : null,
  };
}

/** Faktury poprawiane przez korektę, korekty faktury i możliwe duplikaty wydatku. */
export async function loadRelatedExpenses(
  tx: Tx,
  expense: {
    readonly id: string;
    readonly organizationId: string;
    readonly monoriseInvoiceId: string | null;
    readonly correctedInvoiceIds: readonly string[];
  },
): Promise<{
  corrects: RelatedExpenseRecord[];
  corrections: RelatedExpenseRecord[];
  duplicates: RelatedExpenseRecord[];
}> {
  const duplicateIds = (await findPossibleDuplicates(tx, expense.organizationId, [expense.id])).get(expense.id) ?? [];
  const where: Prisma.ExpenseWhereInput[] = [];
  if (duplicateIds.length > 0) where.push({ id: { in: [...duplicateIds] } });
  if (expense.monoriseInvoiceId !== null) {
    where.push(
      { monoriseInvoiceId: { in: [...expense.correctedInvoiceIds] } },
      { correctedInvoiceIds: { has: expense.monoriseInvoiceId } },
    );
  }
  if (where.length === 0) return { corrects: [], corrections: [], duplicates: [] };

  const rows = await tx.expense.findMany({
    where: { OR: where },
    select: RELATED_SELECT,
    orderBy: [{ documentDate: "asc" }, { id: "asc" }],
  });
  const pick = (matches: (row: RelatedRow) => boolean) => rows.filter(matches).map(toRelatedRecord);
  return {
    corrects: pick(
      (row) => row.monoriseInvoiceId !== null && expense.correctedInvoiceIds.includes(row.monoriseInvoiceId),
    ),
    corrections: pick(
      (row) => expense.monoriseInvoiceId !== null && row.correctedInvoiceIds.includes(expense.monoriseInvoiceId),
    ),
    duplicates: pick((row) => duplicateIds.includes(row.id)),
  };
}
