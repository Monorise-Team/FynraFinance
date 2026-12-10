import type { Tx } from "./index.js";
import { uuidv7 } from "./ids.js";

/** Gotowa lista kategorii przychodów dla firmy (ADR-0111, etap 2); firma może je zmienić albo wyłączyć. */
export const DEFAULT_INCOME_CATEGORIES: readonly string[] = [
  "Sprzedaż usług",
  "Sprzedaż towarów",
  "Dotacje i dofinansowania",
  "Odsetki",
  "Pozostałe przychody",
];

/**
 * Dodaje gotową listę kategorii przychodów, jeśli firma nie ma jeszcze żadnej. Wywołuj w withUser (RLS); dwa
 * równoległe wywołania nie tworzą duplikatów dzięki unikalnej nazwie w firmie (bez względu na wielkość liter).
 * Zwraca liczbę dodanych kategorii.
 */
export async function ensureDefaultIncomeCategories(tx: Tx, organizationId: string): Promise<number> {
  const existing = await tx.incomeCategory.count({ where: { organizationId } });
  if (existing > 0) {
    return 0;
  }
  const result = await tx.incomeCategory.createMany({
    data: DEFAULT_INCOME_CATEGORIES.map((name, index) => ({
      id: uuidv7(),
      organizationId,
      name,
      position: (index + 1) * 10,
    })),
    skipDuplicates: true,
  });
  return result.count;
}
