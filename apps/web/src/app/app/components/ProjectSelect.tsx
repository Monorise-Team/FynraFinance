"use client";

import type { FynraFinanceClient, ProjectRef } from "@fynrafinance/client";
import { Select } from "@monorise-team/ui";
import { useCallback } from "react";
import { useLoad } from "./use-load";

/**
 * Projekt z KivoTasks przy wydatku i przychodzie (ADR-0128). Pokazuj tylko osobie z `entries.manage`, bo lista ma
 * nazwy wszystkich projektów firmy. Gdy firma nie ma projektów, pole znika.
 */
export function ProjectSelect({
  client,
  value,
  saved,
  hint,
  error = null,
  disabled = false,
  className,
  onChange,
}: {
  client: FynraFinanceClient;
  value: string;
  /** Zapisany projekt. Po archiwizacji nie ma go na liście, ale zostaje przy dokumencie. */
  saved: ProjectRef | null;
  hint: string;
  error?: string | null;
  disabled?: boolean;
  className?: string;
  onChange: (projectId: string) => void;
}) {
  const loaded = useLoad(
    useCallback(() => client.projects.list(), [client]),
    "projects",
    "Nie udało się wczytać projektów.",
  );
  const projects = loaded.value ?? [];
  const options = saved && !projects.some((project) => project.id === saved.id) ? [saved, ...projects] : projects;
  if (options.length === 0 && !loaded.error) return null;
  return (
    <div className={className}>
      <Select
        label="Projekt"
        value={value}
        hint={hint}
        error={error ?? loaded.error ?? undefined}
        disabled={disabled || !loaded.value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Bez projektu</option>
        {options.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
      </Select>
    </div>
  );
}
