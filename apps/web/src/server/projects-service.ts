import "server-only";
import { FYNRAFINANCE_PERMISSIONS, type ProjectList, type ProjectRef } from "@fynrafinance/contracts";
import { withUser, type Tx } from "@fynrafinance/db";
import { scopeOf, type PermissionSnapshot } from "@monorise-team/permissions";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { getDb } from "./db";
import { scopeCoversUnit } from "./expenses-access";
import { assertPermission, canReadLaborCosts } from "./permissions";

/** Projekt wydatku albo przychodu w zapytaniu Prisma (`project: { select: PROJECT_SELECT }`). */
export const PROJECT_SELECT = { projectId: true, name: true } as const;

export function toProjectRef(row: { readonly projectId: string; readonly name: string } | null): ProjectRef | null {
  return row && { id: row.projectId, name: row.name };
}

/**
 * Projekt dla zalogowanej osoby (ADR-0128). Nazwę widzi osoba z `entries.manage` w jednostce wpisu, bo ona wybiera
 * projekt, oraz osoba, która widzi rentowność projektów. Dla reszty pole jest puste.
 */
export function visibleProject(
  snapshot: PermissionSnapshot,
  unitId: string | null,
  project: ProjectRef | null,
): ProjectRef | null {
  if (!project) return null;
  const managesEntry = scopeCoversUnit(scopeOf(snapshot, FYNRAFINANCE_PERMISSIONS.keys["entries.manage"]), unitId);
  return managesEntry || canReadLaborCosts(snapshot) ? project : null;
}

/** Wybrać można tylko projekt tej firmy, którego nie zarchiwizowano w KivoTasks. */
export async function assertSelectableProject(tx: Tx, projectId: string): Promise<void> {
  const project = await tx.kivotasksProject.findFirst({
    where: { projectId, archived: false },
    select: { projectId: true },
  });
  if (!project) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "projectId", message: "Wybrany projekt nie istnieje albo jest w archiwum" },
    ]);
  }
}

/** `GET /projects`: projekty z KivoTasks do wyboru przy wydatku i przychodzie, alfabetycznie. */
export async function listProjects(caller: Caller): Promise<ProjectList> {
  await assertPermission(caller, FYNRAFINANCE_PERMISSIONS.keys["entries.manage"]);
  const rows = await withUser(getDb(), caller, (tx) =>
    tx.kivotasksProject.findMany({ where: { archived: false }, select: PROJECT_SELECT }),
  );
  return rows
    .map((row) => toProjectRef(row)!)
    .sort((a, b) => a.name.localeCompare(b.name, "pl") || a.id.localeCompare(b.id));
}
