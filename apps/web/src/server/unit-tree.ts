import type { PermissionSnapshot } from "@monorise-team/permissions";

type Units = PermissionSnapshot["units"];

/** Miejsce jednostki w raporcie: rodzic przed zespołami, a zespoły alfabetycznie. */
export interface UnitTreeRow {
  readonly unitId: string;
  readonly unitName: string | null;
  readonly parentId: string | null;
  /** Poziom w drzewie pokazanych jednostek (0 dla najwyższych). */
  readonly depth: number;
}

/** Jednostka i wszystkie nadrzędne, od najbliższej. */
export function unitWithAncestors(units: Units, unitId: string): string[] {
  const parentOf = new Map(units.map((unit) => [unit.id, unit.parentId]));
  const path = new Set<string>();
  for (
    let current: string | null | undefined = unitId;
    current && !path.has(current);
    current = parentOf.get(current)
  ) {
    path.add(current);
  }
  return [...path];
}

/** Układa pokazane jednostki w drzewo. Zespół, którego rodzica nie widać, trafia pod najbliższą widoczną jednostkę. */
export function layoutUnitTree(
  units: Units,
  shown: ReadonlySet<string>,
  unitNames: ReadonlyMap<string, string>,
): UnitTreeRow[] {
  const parentOf = new Map(units.map((unit) => [unit.id, unit.parentId]));
  const children = new Map<string | null, string[]>();
  for (const unitId of shown) {
    const parent =
      unitWithAncestors(units, unitId)
        .slice(1)
        .find((id) => shown.has(id)) ?? null;
    const list = children.get(parent) ?? [];
    list.push(unitId);
    children.set(parent, list);
  }

  const nameOf = (unitId: string) => unitNames.get(unitId) ?? null;
  // Jednostki bez nazwy (np. po awarii Core) na końcu
  const byName = (a: string, b: string) =>
    (nameOf(a) ?? "￿").localeCompare(nameOf(b) ?? "￿", "pl") || a.localeCompare(b);
  const rows: UnitTreeRow[] = [];
  const visit = (parent: string | null, depth: number) => {
    for (const unitId of (children.get(parent) ?? []).sort(byName)) {
      rows.push({ unitId, unitName: nameOf(unitId), parentId: parentOf.get(unitId) ?? null, depth });
      visit(unitId, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
}
