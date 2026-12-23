"use client";

import type { Currency, ExchangeRateSource } from "@fynrafinance/client";
import { Button, Dialog, TextField } from "@monorise-team/ui";
import { Download, FileText } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { formatDate, formatFileSize, isPreviewableImage, todayInPoland } from "../expense-ui";

/** Pole karty: mała etykieta nad wartością. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs tracking-wide text-text-tertiary uppercase">{label}</dt>
      <dd className="truncate text-sm text-text-primary tabular-nums">{children}</dd>
    </div>
  );
}

interface ShownDocument {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  downloadUrl: string;
}

/**
 * Sekcja „Dokumenty” w karcie: podgląd zdjęć i linki do pobrania, z terminem przechowywania
 * (31 grudnia szóstego roku po roku dokumentu, np. dokument z 2027 do 31.12.2033).
 * Bez `canOpenFiles` (tryb wsparcia, ADR-0119) widać tylko nazwy i rozmiary plików.
 */
export function DocumentsSection({
  documents,
  retainUntil,
  canOpenFiles,
}: {
  documents: readonly ShownDocument[];
  retainUntil?: string | null;
  canOpenFiles: boolean;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-sm font-semibold text-text-primary">Dokumenty</h3>
        {retainUntil ? (
          <p className="text-xs text-text-tertiary">
            Dokument przechowujemy do {formatDate(retainUntil)} (przepisy podatkowe i o rachunkowości).
          </p>
        ) : null}
        {!canOpenFiles && documents.length > 0 ? (
          <p className="text-xs text-text-tertiary">W trybie wsparcia nie można otwierać plików.</p>
        ) : null}
      </div>
      {documents.length === 0 ? (
        <p className="text-sm text-text-secondary">Brak dokumentu.</p>
      ) : !canOpenFiles ? (
        <ul className="grid gap-3 sm:grid-cols-2">
          {documents.map((document) => (
            <li
              key={document.id}
              className="flex items-center gap-2 rounded-control border border-border-primary p-2 text-sm text-text-secondary"
            >
              <FileText className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{document.fileName}</span>
              <span className="shrink-0 text-xs text-text-tertiary">{formatFileSize(document.sizeBytes)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {documents.map((document) => (
            <li key={document.id} className="flex flex-col gap-2 rounded-control border border-border-primary p-2">
              {isPreviewableImage(document.contentType) ? (
                <a
                  href={document.downloadUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="block overflow-hidden rounded-control"
                >
                  <img
                    src={document.downloadUrl}
                    alt={`Dokument ${document.fileName}`}
                    className="max-h-64 w-full bg-bg-secondary object-contain"
                  />
                </a>
              ) : null}
              <a
                href={document.downloadUrl}
                className="flex items-center gap-2 text-sm text-text-secondary hover:text-text-primary"
                download={document.fileName}
              >
                {isPreviewableImage(document.contentType) ? (
                  <Download className="size-4 shrink-0" aria-hidden />
                ) : (
                  <FileText className="size-4 shrink-0" aria-hidden />
                )}
                <span className="truncate">{document.fileName}</span>
                <span className="shrink-0 text-xs text-text-tertiary">{formatFileSize(document.sizeBytes)}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Dokument w walucie z kursem: wydatek albo przychód. */
export interface RateSource {
  currency: Currency;
  documentDate: string | null;
  exchangeRate: string | null;
  exchangeRateDate: string | null;
  exchangeRateTable: string | null;
  exchangeRateSource: ExchangeRateSource | null;
}

/** Linia „Kurs EUR: 4,2512 (NBP, tabela 236/A/NBP/2026, z 4.12.2026)”; bez kursu nic nie pokazuje. */
export function ExchangeRateLine({ source }: { source: RateSource }) {
  if (!source.exchangeRate) return null;
  return (
    <p className="text-sm text-text-secondary">
      Kurs {source.currency}:{" "}
      <span className="text-text-primary tabular-nums">{source.exchangeRate.replace(".", ",")}</span>{" "}
      {source.exchangeRateSource === "MANUAL"
        ? `(ręczny, z ${formatDate(source.exchangeRateDate)})`
        : `(NBP${source.exchangeRateTable ? `, tabela ${source.exchangeRateTable}` : ""}, z ${formatDate(source.exchangeRateDate)})`}
    </p>
  );
}

/** Okno ręcznego kursu waluty: zastępuje kurs NBP i przelicza kwoty na złote. */
export function ExchangeRateDialog({
  source,
  onClose,
  onSave,
}: {
  source: RateSource;
  onClose: () => void;
  onSave: (rate: string, date: string) => void;
}) {
  const formId = useId();
  const [rate, setRate] = useState(source.exchangeRate?.replace(".", ",") ?? "");
  const [date, setDate] = useState(source.exchangeRateDate ?? source.documentDate ?? todayInPoland());
  const [error, setError] = useState<string | null>(null);
  const rateRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // Okno ustawia focus na pierwszym przycisku; przenosimy go do pola kursu po otwarciu.
    const timer = window.setTimeout(() => rateRef.current?.select(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalized = rate.trim().replace(",", ".");
    if (!/^\d{1,6}(\.\d{1,8})?$/.test(normalized) || Number(normalized) <= 0) {
      setError("Wpisz kurs większy od zera, np. 4,2512");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setError("Podaj datę kursu");
      return;
    }
    onSave(normalized, date);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Kurs ${source.currency}`}
      description="Ręczny kurs zastępuje kurs NBP i przelicza kwoty na złote."
      className="max-w-sm"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" size="sm" type="submit" form={formId}>
            Zapisz kurs
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-3">
        <TextField
          label={`Złotych za 1 ${source.currency}`}
          inputMode="decimal"
          placeholder="4,2512"
          value={rate}
          error={error ?? undefined}
          ref={rateRef}
          onChange={(event) => {
            setRate(event.target.value);
            setError(null);
          }}
        />
        <TextField label="Data kursu" type="date" value={date} onChange={(event) => setDate(event.target.value)} />
      </form>
    </Dialog>
  );
}
