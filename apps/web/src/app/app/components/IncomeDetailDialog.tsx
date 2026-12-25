"use client";

import type { FynraFinanceClient, Income } from "@fynrafinance/client";
import { Banner, Button, ConfirmDialog, Dialog, Skeleton, useToast } from "@monorise-team/ui";
import { Pencil, Trash2 } from "lucide-react";
import { useCallback, useState } from "react";
import { VAT_RATE_LABELS, formatApiError, formatDate, formatDateTime, formatMoney } from "../expense-ui";
import { DocumentsSection, ExchangeRateDialog, ExchangeRateLine, Field } from "./detail-parts";
import { useLoad } from "./use-load";

/**
 * Karta przychodu: kwoty (z przeliczeniem na złote), dane dokumentu, dokumenty oraz działania,
 * na które pozwala serwer (`can…`): poprawa, ręczny kurs waluty i usunięcie z wpisem w dzienniku firmy.
 */
export function IncomeDetailDialog({
  client,
  incomeId,
  canOpenFiles,
  onClose,
  onChanged,
  onEdit,
}: {
  client: FynraFinanceClient;
  incomeId: string;
  /** Czy dokumenty mają podgląd i pobieranie (w trybie wsparcia nie, ADR-0119). */
  canOpenFiles: boolean;
  onClose: () => void;
  onChanged: () => void;
  onEdit: (income: Income) => void;
}) {
  const toast = useToast();
  const [version, setVersion] = useState(0);
  const [working, setWorking] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState<"delete" | "rate" | null>(null);

  const loaded = useLoad(
    useCallback(() => client.incomes.get(incomeId), [client, incomeId]),
    `${incomeId}#${version}`,
    "Nie udało się wczytać przychodu.",
  );
  const income = loaded.value;

  const run = async (action: () => Promise<unknown>, success: string, fallback: string, closeAfter = false) => {
    setWorking(true);
    setActionError(null);
    try {
      await action();
      toast.toast({ tone: "success", title: success });
      onChanged();
      if (closeAfter) onClose();
      else setVersion((value) => value + 1);
    } catch (failure) {
      setActionError(formatApiError(failure, fallback));
    } finally {
      setWorking(false);
    }
  };

  const line = income?.lines[0];
  const foreign = income ? income.currency !== "PLN" : false;
  const hasActions = Boolean(income && (income.canDelete || income.canEdit || income.canChangeRate));

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !working) onClose();
        }}
        title={income ? income.customerName : "Przychód"}
        description={
          income ? [income.categoryName, income.unitName, formatDate(income.documentDate)].join(" · ") : undefined
        }
        className="max-w-2xl"
        footer={
          income && hasActions ? (
            <div className="flex flex-wrap justify-end gap-2">
              {income.canDelete ? (
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Trash2 aria-hidden />}
                  disabled={working}
                  onClick={() => setPending("delete")}
                >
                  Usuń
                </Button>
              ) : null}
              {income.canChangeRate ? (
                <Button variant="secondary" size="sm" disabled={working} onClick={() => setPending("rate")}>
                  {income.exchangeRate ? "Zmień kurs" : "Ustaw kurs"}
                </Button>
              ) : null}
              {income.canEdit ? (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Pencil aria-hidden />}
                  disabled={working}
                  onClick={() => onEdit(income)}
                >
                  Popraw
                </Button>
              ) : null}
            </div>
          ) : (
            <Button variant="ghost" size="sm" onClick={onClose}>
              Zamknij
            </Button>
          )
        }
      >
        {loaded.error ? <Banner tone="danger" message={loaded.error} /> : null}
        {!income && !loaded.error ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <Skeleton className="h-16" />
            <Skeleton className="h-24" />
          </div>
        ) : null}
        {income ? (
          <div className="flex flex-col gap-5">
            {actionError ? <Banner tone="danger" message={actionError} /> : null}
            {income.needsExchangeRate ? (
              <Banner
                tone="warning"
                message="NBP nie podał kursu dla tej daty. Ustaw kurs ręcznie, żeby przychód liczył się w złotych."
              />
            ) : null}

            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-col">
                <span className="text-3xl font-semibold text-text-primary tabular-nums">
                  {formatMoney(income.grossAmount, income.currency)}
                </span>
                <span className="text-sm text-text-secondary">
                  brutto
                  {foreign && income.grossAmountPln !== null ? ` · ${formatMoney(income.grossAmountPln)}` : ""}
                </span>
              </div>
              {line ? (
                <dl className="grid grid-cols-3 gap-x-6 gap-y-1 text-sm">
                  <Field label="Netto">{formatMoney(line.netAmount, income.currency)}</Field>
                  <Field label={`VAT ${VAT_RATE_LABELS[line.vatRate].split(" ")[0]}`}>
                    {formatMoney(line.vatAmount, income.currency)}
                  </Field>
                  <Field label="Brutto">{formatMoney(line.grossAmount, income.currency)}</Field>
                </dl>
              ) : null}
            </div>

            {foreign ? <ExchangeRateLine source={income} /> : null}

            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
              <Field label="Klient">{income.customerName}</Field>
              <Field label="NIP">{income.customerTaxId ?? "—"}</Field>
              <Field label="Numer dokumentu">{income.documentNumber ?? "—"}</Field>
              <Field label="Data dokumentu">{formatDate(income.documentDate)}</Field>
              <Field label="Jednostka">{income.unitName ?? "—"}</Field>
              <Field label="Kategoria">{income.categoryName}</Field>
              {income.project ? <Field label="Projekt">{income.project.name}</Field> : null}
            </dl>
            {income.description ? (
              <p className="text-sm whitespace-pre-line text-text-primary">{income.description}</p>
            ) : null}

            <DocumentsSection
              documents={income.documents}
              retainUntil={income.retainUntil}
              canOpenFiles={canOpenFiles}
            />

            <p className="text-xs text-text-tertiary">
              Dodane {formatDateTime(income.createdAt)}
              {income.createdByName ? ` przez ${income.createdByName}` : ""}
              {income.updatedAt !== income.createdAt ? `, zmienione ${formatDateTime(income.updatedAt)}` : ""}.
            </p>
          </div>
        ) : null}
      </Dialog>

      {income ? (
        <>
          <ConfirmDialog
            open={pending === "delete"}
            onOpenChange={(open) => {
              if (!open) setPending(null);
            }}
            title="Usunąć przychód?"
            description={`Przychód i jego dokumenty znikną na stałe. W dzienniku firmy zostanie wpis, kto i kiedy go usunął. Tego nie da się cofnąć. Usuwaj tylko pomyłki: dokument trzeba przechowywać do ${formatDate(income.retainUntil)}.`}
            confirmLabel="Usuń przychód"
            danger
            onConfirm={() => {
              setPending(null);
              void run(
                () => client.incomes.delete(income.id),
                "Przychód usunięty.",
                "Nie udało się usunąć przychodu.",
                true,
              );
            }}
          />
          {pending === "rate" ? (
            <ExchangeRateDialog
              source={income}
              onClose={() => setPending(null)}
              onSave={(rate, date) => {
                setPending(null);
                void run(
                  () => client.incomes.setExchangeRate(income.id, { rate, date }),
                  "Kurs zapisany.",
                  "Nie udało się zapisać kursu.",
                );
              }}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}
