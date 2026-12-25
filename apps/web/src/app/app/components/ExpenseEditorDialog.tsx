"use client";

import type { Expense, ExpenseCategory, FynraFinanceClient, Unit, UpdateExpenseInput } from "@fynrafinance/client";
import { Banner, Button, Dialog, Select, TextArea, TextField } from "@monorise-team/ui";
import { useId, useMemo, useState, type FormEvent } from "react";
import { formatApiError, orderUnitsAsTree, todayInPoland } from "../expense-ui";
import { AmountFields, amountLineInput, amountStateFrom, type AmountState } from "./AmountFields";
import { DocumentField } from "./DocumentField";

interface FormState {
  merchantName: string;
  merchantTaxId: string;
  documentNumber: string;
  documentDate: string;
  ksefNumber: string;
  unitId: string;
  categoryId: string;
  amounts: AmountState;
  description: string;
}

function initialState(expense: Expense | null, defaultUnitId: string): FormState {
  return {
    merchantName: expense?.merchantName ?? "",
    merchantTaxId: expense?.merchantTaxId ?? "",
    documentNumber: expense?.documentNumber ?? "",
    documentDate: expense ? (expense.documentDate ?? "") : todayInPoland(),
    ksefNumber: expense?.ksefNumber ?? "",
    unitId: expense ? (expense.unitId ?? "") : defaultUnitId,
    categoryId: expense?.categoryId ?? "",
    amounts: amountStateFrom(expense?.currency, expense?.lines[0]),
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

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((previous) => ({ ...previous, [key]: value }));
  };

  const buildInput = (): UpdateExpenseInput | string => {
    const line = amountLineInput(form.amounts);
    if (typeof line === "string") return line;
    return {
      unitId: form.unitId || null,
      categoryId: form.categoryId || null,
      merchantName: orNull(form.merchantName),
      merchantTaxId: orNull(form.merchantTaxId),
      documentNumber: orNull(form.documentNumber),
      documentDate: form.documentDate || null,
      ksefNumber: orNull(form.ksefNumber),
      description: orNull(form.description),
      currency: form.amounts.currency,
      lines: line ? [line] : [],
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

        <DocumentField
          documents={saved?.documents ?? []}
          removedIds={removedDocumentIds}
          file={file}
          busy={busy}
          hint="Faktura albo paragon"
          onRemove={(documentId) => setRemovedDocumentIds((previous) => [...previous, documentId])}
          onFileChange={setFile}
        />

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
          <div className="sm:col-span-2">
            <TextField
              label="Numer KSeF"
              hint="Opcjonalnie, z faktury. Dzięki niemu ta sama faktura nie trafi do wydatków dwa razy."
              placeholder="Np. 1234567890-20261225-0A1B2C3D4E5F-7A"
              value={form.ksefNumber}
              maxLength={60}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => update("ksefNumber", event.target.value)}
            />
          </div>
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

        <AmountFields
          value={form.amounts}
          onChange={(change) => setForm((previous) => ({ ...previous, amounts: change(previous.amounts) }))}
          hint={
            form.amounts.currency !== "PLN"
              ? "Kurs średni NBP z ostatniego dnia roboczego przed datą dokumentu dobierze się sam przy złożeniu."
              : undefined
          }
        />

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
