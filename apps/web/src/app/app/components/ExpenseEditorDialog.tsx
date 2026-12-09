"use client";

import {
  MAX_DOCUMENT_BYTES,
  SUPPORTED_CURRENCIES,
  VAT_RATES,
  type Currency,
  type Expense,
  type ExpenseCategory,
  type FynraFinanceClient,
  type Unit,
  type UpdateExpenseInput,
  type VatRate,
} from "@fynrafinance/client";
import { Banner, Button, Dialog, Select, TextArea, TextField } from "@monorise-team/ui";
import { FileText, RotateCcw, Trash2 } from "lucide-react";
import { useId, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import {
  DOCUMENT_FILE_ACCEPT,
  VAT_RATE_LABELS,
  computeVatMinor,
  formatApiError,
  formatFileSize,
  formatMoney,
  minorToInput,
  orderUnitsAsTree,
  parseMoneyInput,
  todayInPoland,
  vatRateHasAmount,
} from "../expense-ui";

interface FormState {
  merchantName: string;
  merchantTaxId: string;
  documentNumber: string;
  documentDate: string;
  unitId: string;
  categoryId: string;
  currency: Currency;
  net: string;
  vatRate: VatRate;
  vat: string;
  vatTouched: boolean;
  description: string;
}

function initialState(expense: Expense | null, defaultUnitId: string): FormState {
  const line = expense?.lines[0];
  const net = line?.netAmount ?? null;
  const rate = line?.vatRate ?? "23";
  const vatTouched = line ? line.vatAmount !== computeVatMinor(line.netAmount, line.vatRate) : false;
  return {
    merchantName: expense?.merchantName ?? "",
    merchantTaxId: expense?.merchantTaxId ?? "",
    documentNumber: expense?.documentNumber ?? "",
    documentDate: expense ? (expense.documentDate ?? "") : todayInPoland(),
    unitId: expense ? (expense.unitId ?? "") : defaultUnitId,
    categoryId: expense?.categoryId ?? "",
    currency: expense?.currency ?? "PLN",
    net: minorToInput(net),
    vatRate: rate,
    vat: minorToInput(line?.vatAmount),
    vatTouched,
    description: expense?.description ?? "",
  };
}

function orNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Formularz wydatku: nowy (`expense = null`) albo szkic do poprawy. Zapisuje szkic albo od razu
 * składa go do akceptacji. VAT liczy się sam z netto i stawki; po ręcznej poprawie zostaje wpisana kwota.
 */
export function ExpenseEditorDialog({
  client,
  expense,
  units,
  myUnitIds,
  categories,
  onClose,
  onSaved,
}: {
  client: FynraFinanceClient;
  expense: Expense | null;
  units: readonly Unit[];
  myUnitIds: readonly string[];
  categories: readonly ExpenseCategory[];
  onClose: () => void;
  onSaved: (expense: Expense, submitted: boolean) => void;
}) {
  const formId = useId();
  const [saved, setSaved] = useState<Expense | null>(expense);
  const [form, setForm] = useState<FormState>(() => initialState(expense, myUnitIds[0] ?? ""));
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [removedDocumentIds, setRemovedDocumentIds] = useState<readonly string[]>([]);
  const [working, setWorking] = useState<"draft" | "submit" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const orderedUnits = useMemo(() => orderUnitsAsTree(units), [units]);
  const categoryOptions = useMemo(() => {
    const active: { id: string; name: string; active: boolean }[] = categories.filter((category) => category.active);
    const currentId = saved?.categoryId;
    if (currentId && !active.some((category) => category.id === currentId)) {
      // Kategoria wyłączona po dodaniu szkicu: zostaje widoczna, żeby nie zmienić jej po cichu.
      active.push({ id: currentId, name: saved?.categoryName ?? "Kategoria", active: false });
    }
    return active;
  }, [categories, saved?.categoryId, saved?.categoryName]);

  const netMinor = parseMoneyInput(form.net);
  const rateHasAmount = vatRateHasAmount(form.vatRate);
  const autoVat = netMinor !== null && !Number.isNaN(netMinor) ? computeVatMinor(netMinor, form.vatRate) : null;
  const vatMinor = !rateHasAmount ? 0 : form.vatTouched ? parseMoneyInput(form.vat) : autoVat;
  const grossMinor =
    netMinor !== null && !Number.isNaN(netMinor) && vatMinor !== null && !Number.isNaN(vatMinor)
      ? netMinor + vatMinor
      : null;
  const netError = netMinor !== null && Number.isNaN(netMinor) ? "Wpisz kwotę, np. 120,50" : undefined;
  const vatError = vatMinor !== null && Number.isNaN(vatMinor) ? "Wpisz kwotę, np. 27,72" : undefined;

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((previous) => ({ ...previous, [key]: value }));
  };

  const existingDocuments = (saved?.documents ?? []).filter((document) => !removedDocumentIds.includes(document.id));

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0] ?? null;
    if (chosen && chosen.size > MAX_DOCUMENT_BYTES) {
      setFile(null);
      setFileError(
        `Plik jest za duży: ${formatFileSize(chosen.size)}. Najwięcej ${formatFileSize(MAX_DOCUMENT_BYTES)}.`,
      );
      event.target.value = "";
      return;
    }
    setFileError(null);
    setFile(chosen);
  };

  const buildInput = (): UpdateExpenseInput | string => {
    if (netError || vatError) return "Popraw kwoty w formularzu.";
    let lines: UpdateExpenseInput["lines"] = [];
    if (netMinor !== null) {
      if (grossMinor === null || grossMinor <= 0) return "Kwota brutto musi być większa od zera.";
      lines = [{ description: null, netAmount: netMinor, vatRate: form.vatRate, vatAmount: vatMinor ?? 0 }];
    }
    return {
      unitId: form.unitId || null,
      categoryId: form.categoryId || null,
      merchantName: orNull(form.merchantName),
      merchantTaxId: orNull(form.merchantTaxId),
      documentNumber: orNull(form.documentNumber),
      documentDate: form.documentDate || null,
      description: orNull(form.description),
      currency: form.currency,
      lines,
    };
  };

  const save = async (submit: boolean) => {
    const input = buildInput();
    if (typeof input === "string") {
      setError(input);
      return;
    }
    setWorking(submit ? "submit" : "draft");
    setError(null);
    let current = saved;
    try {
      current = current
        ? await client.expenses.update(current.id, input)
        : await client.expenses.create({ ...input, currency: input.currency ?? "PLN" });
      setSaved(current);
      for (const documentId of removedDocumentIds) {
        await client.expenses.deleteDocument(current.id, documentId);
      }
      if (removedDocumentIds.length > 0) setRemovedDocumentIds([]);
      if (file) {
        await client.expenses.uploadDocument(current.id, file, file.name);
        setFile(null);
      }
      const result = submit ? await client.expenses.submit(current.id) : await client.expenses.get(current.id);
      onSaved(result, submit);
    } catch (failure) {
      if (current) {
        // Szkic już istnieje: kolejny zapis go poprawi, a nie utworzy drugi.
        const fresh = await client.expenses.get(current.id).catch(() => current);
        setSaved(fresh);
      }
      setError(formatApiError(failure, submit ? "Nie udało się złożyć wydatku." : "Nie udało się zapisać wydatku."));
    } finally {
      setWorking(null);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void save(true);
  };

  const busy = working !== null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={expense ? "Popraw wydatek" : "Dodaj wydatek"}
      description="Dodaj zdjęcie albo PDF dokumentu i przepisz z niego dane. Szkic widzisz tylko Ty, a złożony wydatek trafia do akceptacji."
      className="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void save(false)}>
            {working === "draft" ? "Zapisywanie…" : "Zapisz szkic"}
          </Button>
          <Button variant="primary" size="sm" type="submit" form={formId} disabled={busy}>
            {working === "submit" ? "Składanie…" : "Złóż do akceptacji"}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-4">
        {error ? <Banner tone="danger" message={error} /> : null}

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-text-primary">Dokument</legend>
          {existingDocuments.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {existingDocuments.map((document) => (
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
                    onClick={() => setRemovedDocumentIds((previous) => [...previous, document.id])}
                  >
                    Usuń
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <input
            id={`${formId}-file`}
            type="file"
            accept={DOCUMENT_FILE_ACCEPT}
            aria-label="Zdjęcie albo PDF dokumentu"
            disabled={busy}
            onChange={handleFileChange}
            className="block w-full rounded-control border border-border-primary bg-bg-primary px-3 py-2 text-sm text-text-primary file:mr-3 file:rounded-control file:border-0 file:bg-bg-secondary file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-text-primary"
          />
          <span className={fileError ? "text-xs text-danger" : "text-xs text-text-tertiary"}>
            {fileError ??
              (file
                ? `Wybrano: ${file.name} (${formatFileSize(file.size)})`
                : `Faktura albo paragon: zdjęcie (JPEG, PNG, WebP, HEIC) albo PDF, najwięcej ${formatFileSize(MAX_DOCUMENT_BYTES)}.`)}
          </span>
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label="Kontrahent"
            placeholder="Np. Orlen, Hotel Kraków"
            value={form.merchantName}
            maxLength={200}
            onChange={(event) => update("merchantName", event.target.value)}
          />
          <TextField
            label="NIP kontrahenta"
            hint="Opcjonalnie, z faktury"
            inputMode="numeric"
            value={form.merchantTaxId}
            maxLength={40}
            onChange={(event) => update("merchantTaxId", event.target.value)}
          />
          <TextField
            label="Numer dokumentu"
            placeholder="Np. FV/12/2026"
            value={form.documentNumber}
            maxLength={100}
            onChange={(event) => update("documentNumber", event.target.value)}
          />
          <TextField
            label="Data dokumentu"
            type="date"
            value={form.documentDate}
            onChange={(event) => update("documentDate", event.target.value)}
          />
          <Select label="Jednostka" value={form.unitId} onChange={(event) => update("unitId", event.target.value)}>
            <option value="">Wybierz jednostkę</option>
            {orderedUnits.map(({ unit, depth }) => (
              <option key={unit.id} value={unit.id}>
                {`${"\u00a0\u00a0".repeat(depth)}${unit.name}`}
              </option>
            ))}
          </Select>
          <Select
            label="Kategoria"
            value={form.categoryId}
            hint={categoryOptions.length === 0 ? "Księgowość nie dodała jeszcze kategorii." : undefined}
            onChange={(event) => update("categoryId", event.target.value)}
          >
            <option value="">Wybierz kategorię</option>
            {categoryOptions.map((category) => (
              <option key={category.id} value={category.id}>
                {category.active ? category.name : `${category.name} (wyłączona)`}
              </option>
            ))}
          </Select>
        </div>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-sm font-medium text-text-primary">Kwoty</legend>
          <div className="grid gap-3 sm:grid-cols-[5.5rem_1fr_14rem_1fr]">
            <Select
              label="Waluta"
              value={form.currency}
              onChange={(event) => update("currency", event.target.value as Currency)}
            >
              {SUPPORTED_CURRENCIES.map((currency) => (
                <option key={currency} value={currency}>
                  {currency}
                </option>
              ))}
            </Select>
            <TextField
              label="Netto"
              inputMode="decimal"
              placeholder="0,00"
              value={form.net}
              error={netError}
              onChange={(event) => update("net", event.target.value)}
            />
            <Select
              label="Stawka VAT"
              value={form.vatRate}
              onChange={(event) => update("vatRate", event.target.value as VatRate)}
            >
              {VAT_RATES.map((rate) => (
                <option key={rate} value={rate}>
                  {VAT_RATE_LABELS[rate]}
                </option>
              ))}
            </Select>
            <TextField
              label="VAT"
              inputMode="decimal"
              placeholder="0,00"
              disabled={!rateHasAmount}
              value={!rateHasAmount ? "0,00" : form.vatTouched ? form.vat : minorToInput(autoVat)}
              error={vatError}
              onChange={(event) => setForm((previous) => ({ ...previous, vat: event.target.value, vatTouched: true }))}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-text-secondary">
              Brutto:{" "}
              <span className="font-semibold text-text-primary tabular-nums">
                {grossMinor === null ? "—" : formatMoney(grossMinor, form.currency)}
              </span>
            </p>
            {rateHasAmount && form.vatTouched ? (
              <Button
                variant="ghost"
                size="xs"
                icon={<RotateCcw aria-hidden />}
                onClick={() => setForm((previous) => ({ ...previous, vat: "", vatTouched: false }))}
              >
                Przelicz VAT
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-text-tertiary">
            VAT liczy się sam z kwoty netto i stawki. Jeśli na dokumencie jest inna kwota, popraw ją w polu VAT.
            {form.currency !== "PLN"
              ? " Kurs średni NBP z ostatniego dnia roboczego przed datą dokumentu dobierze się sam przy złożeniu."
              : ""}
          </p>
        </fieldset>

        <TextArea
          label="Opis"
          hint="Po co był ten wydatek, np. „Paliwo na dojazd do klienta Acme”"
          rows={2}
          maxLength={1000}
          value={form.description}
          onChange={(event) => update("description", event.target.value)}
        />
      </form>
    </Dialog>
  );
}
