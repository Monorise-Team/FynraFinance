import type { Tx } from "./index.js";
import { uuidv7 } from "./ids.js";

/** Gotowa lista kategorii wydatków dla nowej firmy (ADR-0111, etap 1); firma może je zmienić albo wyłączyć. */
export const DEFAULT_EXPENSE_CATEGORIES: readonly string[] = [
  "Materiały biurowe",
  "Materiały magazynowe",
  "Paliwo",
  "Podróże i noclegi",
  "Posiłki",
  "Oprogramowanie",
  "Telefon i internet",
  "Szkolenia",
  "Usługi zewnętrzne",
  "Inne",
];

/**
 * Dodaje gotową listę kategorii, jeśli firma nie ma jeszcze żadnej. Wywołuj w withUser (RLS); dwa równoległe
 * wywołania nie tworzą duplikatów dzięki unikalnej nazwie w firmie (bez względu na wielkość liter).
 * Zwraca liczbę dodanych kategorii.
 */
export async function ensureDefaultExpenseCategories(tx: Tx, organizationId: string): Promise<number> {
  const existing = await tx.expenseCategory.count({ where: { organizationId } });
  if (existing > 0) {
    return 0;
  }
  const result = await tx.expenseCategory.createMany({
    data: DEFAULT_EXPENSE_CATEGORIES.map((name, index) => ({
      id: uuidv7(),
      organizationId,
      name,
      position: (index + 1) * 10,
    })),
    skipDuplicates: true,
  });
  return result.count;
}
