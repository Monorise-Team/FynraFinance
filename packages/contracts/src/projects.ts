/**
 * Projekty z KivoTasks przy wydatkach i przychodach FynraFinance (K-19, ADR-0128). Projekt wybiera i widzi osoba
 * z `entries.manage`. Reszta osób zobaczyłaby nazwy projektów, do których nie ma dostępu w KivoTasks.
 */
import { z } from "zod";

/** Projekt przypisany do wydatku albo przychodu. */
export const ProjectRef = z.object({
  id: z.uuid(),
  name: z.string(),
});
export type ProjectRef = z.infer<typeof ProjectRef>;

export const ProjectList = z.array(ProjectRef);
export type ProjectList = z.infer<typeof ProjectList>;

/** Projekt wydatku; `null` usuwa przypisanie. */
export const SetExpenseProjectInput = z.object({
  projectId: z.uuid().nullable(),
});
export type SetExpenseProjectInput = z.infer<typeof SetExpenseProjectInput>;
