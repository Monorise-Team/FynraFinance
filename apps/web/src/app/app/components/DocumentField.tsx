"use client";

import { MAX_DOCUMENT_BYTES } from "@fynrafinance/client";
import { Button } from "@monorise-team/ui";
import { FileText, Trash2 } from "lucide-react";
import { useId, useState, type ChangeEvent } from "react";
import { DOCUMENT_FILE_ACCEPT, formatFileSize } from "../expense-ui";

interface SavedDocument {
  id: string;
  fileName: string;
  sizeBytes: number;
}

/**
 * Wybór pliku dokumentu: zapisane dokumenty z przyciskiem „Usuń” i nowy plik (zdjęcie albo PDF).
 * Za duży plik jest odrzucany od razu, zanim trafi na serwer.
 */
export function DocumentField({
  documents,
  removedIds,
  file,
  busy,
  hint,
  onRemove,
  onFileChange,
}: {
  documents: readonly SavedDocument[];
  removedIds: readonly string[];
  file: File | null;
  busy: boolean;
  hint: string;
  onRemove: (documentId: string) => void;
  onFileChange: (file: File | null) => void;
}) {
  const inputId = useId();
  const [fileError, setFileError] = useState<string | null>(null);
  const visible = documents.filter((document) => !removedIds.includes(document.id));

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0] ?? null;
    if (chosen && chosen.size > MAX_DOCUMENT_BYTES) {
      onFileChange(null);
      setFileError(
        `Plik jest za duży: ${formatFileSize(chosen.size)}. Najwięcej ${formatFileSize(MAX_DOCUMENT_BYTES)}.`,
      );
      event.target.value = "";
      return;
    }
    setFileError(null);
    onFileChange(chosen);
  };

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium text-text-primary">Dokument</legend>
      {visible.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {visible.map((document) => (
            <li key={document.id} className="flex items-center justify-between gap-2 text-sm">
              <span className="flex min-w-0 items-center gap-2 text-text-secondary">
                <FileText className="size-4 shrink-0" aria-hidden />
                <span className="truncate">{document.fileName}</span>
                <span className="shrink-0 text-xs text-text-tertiary">{formatFileSize(document.sizeBytes)}</span>
              </span>
              <Button
                variant="ghost"
                size="xs"
                icon={<Trash2 aria-hidden />}
                disabled={busy}
                aria-label={`Usuń dokument ${document.fileName}`}
                onClick={() => onRemove(document.id)}
              >
                Usuń
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <input
        id={inputId}
        type="file"
        accept={DOCUMENT_FILE_ACCEPT}
        aria-label="Zdjęcie albo PDF dokumentu"
        disabled={busy}
        onChange={handleChange}
        className="block w-full rounded-control border border-border-primary bg-bg-primary px-3 py-2 text-sm text-text-primary file:mr-3 file:rounded-control file:border-0 file:bg-bg-secondary file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-text-primary"
      />
      <span className={fileError ? "text-xs text-danger" : "text-xs text-text-tertiary"}>
        {fileError ??
          (file
            ? `Wybrano: ${file.name} (${formatFileSize(file.size)})`
            : `${hint}: zdjęcie (JPEG, PNG, WebP, HEIC) albo PDF, najwięcej ${formatFileSize(MAX_DOCUMENT_BYTES)}.`)}
      </span>
    </fieldset>
  );
}
