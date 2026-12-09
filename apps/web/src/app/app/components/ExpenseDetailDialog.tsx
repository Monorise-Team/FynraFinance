"use client";

import type { Expense, FynraFinanceClient } from "@fynrafinance/client";
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Dialog,
  InputDialog,
  Skeleton,
  TextField,
  useToast,
} from "@monorise-team/ui";
import { Check, CircleDollarSign, Download, FileText, Pencil, Send, Trash2, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  EXPENSE_EVENT_LABELS,
  EXPENSE_STATUS_LABELS,
  EXPENSE_STATUS_TONES,
  VAT_RATE_LABELS,
  formatApiError,
  formatDate,
  formatDateTime,
  formatFileSize,
  formatMoney,
  isPreviewableImage,
  todayInPoland,
} from "../expense-ui";
import { useLoad } from "./use-load";

type PendingAction = "delete" | "reject" | "settle" | "rate" | null;

/**
 * Karta wydatku: dane dokumentu, kwoty (z przeliczeniem na złote), dokumenty, historia i działania,
 * na które pozwala serwer (`can…`): poprawa, złożenie, wycofanie, usunięcie, akceptacja, odrzucenie
 * z powodem, rozliczenie i ręczny kurs waluty.
 */
export function ExpenseDetailDialog({
  client,
  expenseId,
  onClose,
  onChanged,
  onEdit,
}: {
  client: FynraFinanceClient;
  expenseId: string;
  onClose: () => void;
  onChanged: () => void;
  onEdit: (expense: Expense) => void;
}) {
  const toast = useToast();
  const [version, setVersion] = useState(0);
  const [working, setWorking] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAction>(null);

  const loaded = useLoad(
    useCallback(() => client.expenses.get(expenseId), [client, expenseId]),
    `${expenseId}#${version}`,
    "Nie udało się wczytać wydatku.",
  );
  const expense = loaded.value;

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

  const title = expense ? (expense.merchantName ?? "Wydatek bez kontrahenta") : "Wydatek";

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !working) onClose();
        }}
        title={title}
        description={expense ? <ExpenseSubtitle expense={expense} /> : undefined}
        className="max-w-2xl"
        footer={
          expense ? (
            <ExpenseActions
              expense={expense}
              working={working}
              onEdit={() => onEdit(expense)}
              onSubmit={() =>
                void run(
                  () => client.expenses.submit(expense.id),
                  "Wydatek złożony. Czeka na akceptację.",
                  "Nie udało się złożyć wydatku.",
                )
              }
              onWithdraw={() =>
                void run(
                  () => client.expenses.withdraw(expense.id),
                  "Wydatek wycofany. Znów jest szkicem.",
                  "Nie udało się wycofać wydatku.",
                )
              }
              onApprove={() =>
                void run(
                  () => client.expenses.approve(expense.id),
                  "Wydatek zaakceptowany.",
                  "Nie udało się zaakceptować wydatku.",
                )
              }
              onPending={setPending}
              onClose={onClose}
            />
          ) : (
            <Button variant="ghost" size="sm" onClick={onClose}>
              Zamknij
            </Button>
          )
        }
      >
        {loaded.error ? <Banner tone="danger" message={loaded.error} /> : null}
        {!expense && !loaded.error ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <Skeleton className="h-16" />
            <Skeleton className="h-24" />
          </div>
        ) : null}
        {expense ? <ExpenseBody expense={expense} actionError={actionError} /> : null}
      </Dialog>

      {expense ? (
        <>
          <ConfirmDialog
            open={pending === "delete"}
            onOpenChange={(open) => {
              if (!open) setPending(null);
            }}
            title="Usunąć szkic?"
            description="Szkic i jego dokumenty znikną na stałe. Tego nie da się cofnąć."
            confirmLabel="Usuń szkic"
            danger
            onConfirm={() => {
              setPending(null);
              void run(
                () => client.expenses.delete(expense.id),
                "Szkic usunięty.",
                "Nie udało się usunąć szkicu.",
                true,
              );
            }}
          />
          <InputDialog
            open={pending === "reject"}
            onOpenChange={(open) => {
              if (!open) setPending(null);
            }}
            title="Odrzucić wydatek?"
            description={`${expense.authorName ?? "Osoba, która go złożyła,"} dostanie e-mail z powodem. Po poprawie wydatek wraca do szkicu i można złożyć go ponownie.`}
            label="Powód odrzucenia"
            placeholder="Np. brak NIP firmy na fakturze"
            validate={(value) => {
              if (!value.trim()) return "Podaj powód odrzucenia";
              return value.length > 500 ? "Najwyżej 500 znaków" : null;
            }}
            confirmLabel="Odrzuć wydatek"
            onConfirm={(value) => {
              setPending(null);
              void run(
                () => client.expenses.reject(expense.id, { reason: value.trim() }),
                "Wydatek odrzucony.",
                "Nie udało się odrzucić wydatku.",
              );
            }}
          />
          <ConfirmDialog
            open={pending === "settle"}
            onOpenChange={(open) => {
              if (!open) setPending(null);
            }}
            title="Oznaczyć jako rozliczony?"
            description="Zrób to, gdy dokument jest zaksięgowany, a pieniądze zwrócone osobie, która zapłaciła. Rozliczonego wydatku nie można już zmienić."
            confirmLabel="Rozlicz"
            onConfirm={() => {
              setPending(null);
              void run(
                () => client.expenses.settle(expense.id),
                "Wydatek rozliczony.",
                "Nie udało się rozliczyć wydatku.",
              );
            }}
          />
          {pending === "rate" ? (
            <ExchangeRateDialog
              expense={expense}
              onClose={() => setPending(null)}
              onSave={(rate, date) => {
                setPending(null);
                void run(
                  () => client.expenses.setExchangeRate(expense.id, { rate, date }),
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

function ExpenseSubtitle({ expense }: { expense: Expense }) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Badge tone={EXPENSE_STATUS_TONES[expense.status]}>{EXPENSE_STATUS_LABELS[expense.status]}</Badge>
      <span>{[expense.authorName, expense.unitName, expense.categoryName].filter(Boolean).join(" · ") || "Szkic"}</span>
    </span>
  );
}

function ExpenseActions({
  expense,
  working,
  onEdit,
  onSubmit,
  onWithdraw,
  onApprove,
  onPending,
  onClose,
}: {
  expense: Expense;
  working: boolean;
  onEdit: () => void;
  onSubmit: () => void;
  onWithdraw: () => void;
  onApprove: () => void;
  onPending: (action: PendingAction) => void;
  onClose: () => void;
}) {
  const buttons: ReactNode[] = [];
  if (expense.canDelete) {
    buttons.push(
      <Button
        key="delete"
        variant="ghost"
        size="sm"
        icon={<Trash2 aria-hidden />}
        disabled={working}
        onClick={() => onPending("delete")}
      >
        Usuń
      </Button>,
    );
  }
  if (expense.canWithdraw) {
    buttons.push(
      <Button
        key="withdraw"
        variant="ghost"
        size="sm"
        icon={<Undo2 aria-hidden />}
        disabled={working}
        onClick={onWithdraw}
      >
        Wycofaj
      </Button>,
    );
  }
  if (expense.canChangeRate) {
    buttons.push(
      <Button key="rate" variant="secondary" size="sm" disabled={working} onClick={() => onPending("rate")}>
        {expense.exchangeRate ? "Zmień kurs" : "Ustaw kurs"}
      </Button>,
    );
  }
  if (expense.canEdit) {
    buttons.push(
      <Button
        key="edit"
        variant="secondary"
        size="sm"
        icon={<Pencil aria-hidden />}
        disabled={working}
        onClick={onEdit}
      >
        Popraw
      </Button>,
    );
  }
  if (expense.canReject) {
    buttons.push(
      <Button
        key="reject"
        variant="secondary"
        size="sm"
        icon={<X aria-hidden />}
        disabled={working}
        onClick={() => onPending("reject")}
      >
        Odrzuć
      </Button>,
    );
  }
  if (expense.canSubmit) {
    buttons.push(
      <Button
        key="submit"
        variant="primary"
        size="sm"
        icon={<Send aria-hidden />}
        disabled={working}
        onClick={onSubmit}
      >
        Złóż do akceptacji
      </Button>,
    );
  }
  if (expense.canApprove) {
    buttons.push(
      <Button
        key="approve"
        variant="primary"
        size="sm"
        icon={<Check aria-hidden />}
        disabled={working}
        onClick={onApprove}
      >
        Akceptuj
      </Button>,
    );
  }
  if (expense.canSettle) {
    buttons.push(
      <Button
        key="settle"
        variant="primary"
        size="sm"
        icon={<CircleDollarSign aria-hidden />}
        disabled={working}
        onClick={() => onPending("settle")}
      >
        Rozlicz
      </Button>,
    );
  }
  if (buttons.length === 0) {
    return (
      <Button variant="ghost" size="sm" onClick={onClose}>
        Zamknij
      </Button>
    );
  }
  return <div className="flex flex-wrap justify-end gap-2">{buttons}</div>;
}

function ExpenseBody({ expense, actionError }: { expense: Expense; actionError: string | null }) {
  const line = expense.lines[0];
  const foreign = expense.currency !== "PLN";
  return (
    <div className="flex flex-col gap-5">
      {actionError ? <Banner tone="danger" message={actionError} /> : null}
      {expense.status === "REJECTED" && expense.rejectionReason ? (
        <Banner tone="danger" title="Powód odrzucenia" message={expense.rejectionReason} />
      ) : null}
      {expense.needsExchangeRate && expense.status !== "DRAFT" ? (
        <Banner
          tone="warning"
          message="NBP nie podał kursu dla tej daty. Księgowość ustawi kurs ręcznie przed rozliczeniem."
        />
      ) : null}

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col">
          <span className="text-3xl font-semibold text-text-primary tabular-nums">
            {formatMoney(expense.grossAmount, expense.currency)}
          </span>
          <span className="text-sm text-text-secondary">
            brutto
            {foreign && expense.grossAmountPln !== null ? ` · ${formatMoney(expense.grossAmountPln)}` : ""}
          </span>
        </div>
        {line ? (
          <dl className="grid grid-cols-3 gap-x-6 gap-y-1 text-sm">
            <Field label="Netto">{formatMoney(line.netAmount, expense.currency)}</Field>
            <Field label={`VAT ${VAT_RATE_LABELS[line.vatRate].split(" ")[0]}`}>
              {formatMoney(line.vatAmount, expense.currency)}
            </Field>
            <Field label="Brutto">{formatMoney(line.grossAmount, expense.currency)}</Field>
          </dl>
        ) : null}
      </div>

      {foreign && expense.exchangeRate ? (
        <p className="text-sm text-text-secondary">
          Kurs {expense.currency}:{" "}
          <span className="text-text-primary tabular-nums">{expense.exchangeRate.replace(".", ",")}</span>{" "}
          {expense.exchangeRateSource === "MANUAL"
            ? `(ręczny, z ${formatDate(expense.exchangeRateDate)})`
            : `(NBP${expense.exchangeRateTable ? `, tabela ${expense.exchangeRateTable}` : ""}, z ${formatDate(expense.exchangeRateDate)})`}
        </p>
      ) : null}

      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
        <Field label="Kontrahent">{expense.merchantName ?? "—"}</Field>
        <Field label="NIP">{expense.merchantTaxId ?? "—"}</Field>
        <Field label="Numer dokumentu">{expense.documentNumber ?? "—"}</Field>
        <Field label="Data dokumentu">{formatDate(expense.documentDate)}</Field>
        <Field label="Jednostka">{expense.unitName ?? "—"}</Field>
        <Field label="Kategoria">{expense.categoryName ?? "—"}</Field>
      </dl>
      {expense.description ? (
        <p className="text-sm whitespace-pre-line text-text-primary">{expense.description}</p>
      ) : null}

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-text-primary">Dokumenty</h3>
        {expense.documents.length === 0 ? (
          <p className="text-sm text-text-secondary">Brak dokumentu.</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {expense.documents.map((document) => (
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

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-text-primary">Historia</h3>
        <ol className="flex flex-col gap-1.5">
          {expense.events.map((event) => (
            <li key={event.id} className="flex flex-wrap items-baseline gap-x-2 text-sm">
              <span className="text-text-primary">{EXPENSE_EVENT_LABELS[event.type]}</span>
              <span className="text-text-secondary">{event.actorName ?? "Ktoś z firmy"}</span>
              <span className="text-xs text-text-tertiary tabular-nums">{formatDateTime(event.createdAt)}</span>
              {event.note ? <span className="w-full text-xs text-text-tertiary">„{event.note}”</span> : null}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs tracking-wide text-text-tertiary uppercase">{label}</dt>
      <dd className="truncate text-sm text-text-primary tabular-nums">{children}</dd>
    </div>
  );
}

function ExchangeRateDialog({
  expense,
  onClose,
  onSave,
}: {
  expense: Expense;
  onClose: () => void;
  onSave: (rate: string, date: string) => void;
}) {
  const formId = useId();
  const [rate, setRate] = useState(expense.exchangeRate?.replace(".", ",") ?? "");
  const [date, setDate] = useState(expense.exchangeRateDate ?? expense.documentDate ?? todayInPoland());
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
      title={`Kurs ${expense.currency}`}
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
          label={`Złotych za 1 ${expense.currency}`}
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
