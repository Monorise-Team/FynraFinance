"use client";

import type { CreateIncomeInput, FynraFinanceClient, Income, IncomeCategory, Unit } from "@fynrafinance/client";
import { Banner, Button, Dialog, Select, TextArea, TextField } from "@monorise-team/ui";
import { useId, useMemo, useState, type FormEvent } from "react";
import { formatApiError, orderUnitsAsTree, todayInPoland } from "../expense-ui";
import { AmountFields, amountLineInput, amountStateFrom, type AmountState } from "./AmountFields";
import { DocumentField } from "./DocumentField";
import { ProjectSelect } from "./ProjectSelect";

interface FormState {
  customerName: string;
  customerTaxId: string;
  documentNumber: string;
  documentDate: string;
  unitId: string;
  categoryId: string;
  projectId: string;
  amounts: AmountState;
  description: string;
}

function initialState(income: Income | null, defaultUnitId: string): FormState {
  return {
    customerName: income?.customerName ?? "",
    customerTaxId: income?.customerTaxId ?? "",
    documentNumber: income?.documentNumber ?? "",
    documentDate: income?.documentDate ?? todayInPoland(),
    unitId: income?.unitId ?? defaultUnitId,
    categoryId: income?.categoryId ?? "",
    projectId: income?.project?.id ?? "",
    amounts: amountStateFrom(income?.currency, income?.lines[0]),
    description: income?.description ?? "",
  };
}

function orNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Formularz przychodu: nowy (`income = null`) albo poprawa zapisanego. Przychód nie ma akceptacji,
 * więc zapis od razu go dodaje. Kurs NBP dobiera serwer przy zapisie dokumentu w walucie obcej.
 */
export function IncomeEditorDialog({
  client,
  income,
  units,
  myUnitIds,
  categories,
  onClose,
  onSaved,
}: {
  client: FynraFinanceClient;
  income: Income | null;
  units: readonly Unit[];
  myUnitIds: readonly string[];
  categories: readonly IncomeCategory[];
  onClose: () => void;
  onSaved: (income: Income, created: boolean) => void;
}) {
  const formId = useId();
  const [saved, setSaved] = useState<Income | null>(income);
  const [form, setForm] = useState<FormState>(() => initialState(income, myUnitIds[0] ?? ""));
  const [file, setFile] = useState<File | null>(null);
  const [removedDocumentIds, setRemovedDocumentIds] = useState<readonly string[]>([]);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const orderedUnits = useMemo(() => orderUnitsAsTree(units), [units]);
  const categoryOptions = useMemo(() => {
    const active: { id: string; name: string; active: boolean }[] = categories.filter((category) => category.active);
    if (saved && !active.some((category) => category.id === saved.categoryId)) {
      // Kategoria wyłączona po zapisaniu przychodu: zostaje widoczna, żeby nie zmienić jej po cichu.
      active.push({ id: saved.categoryId, name: saved.categoryName, active: false });
    }
    return active;
  }, [categories, saved]);

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((previous) => ({ ...previous, [key]: value }));
  };

  const buildInput = (): CreateIncomeInput | string => {
    if (!form.customerName.trim()) return "Podaj klienta.";
    if (!form.documentDate) return "Podaj datę dokumentu.";
    if (!form.unitId) return "Wybierz jednostkę.";
    if (!form.categoryId) return "Wybierz kategorię przychodu.";
    const line = amountLineInput(form.amounts);
    if (typeof line === "string") return line;
    if (!line) return "Podaj kwotę netto.";
    return {
      unitId: form.unitId,
      categoryId: form.categoryId,
      projectId: form.projectId || null,
      customerName: form.customerName.trim(),
      customerTaxId: orNull(form.customerTaxId),
      documentNumber: orNull(form.documentNumber),
      documentDate: form.documentDate,
      description: orNull(form.description),
      currency: form.amounts.currency,
      lines: [line],
    };
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const input = buildInput();
    if (typeof input === "string") {
      setError(input);
      return;
    }
    setWorking(true);
    setError(null);
    let current = saved;
    const created = !current;
    try {
      current = current ? await client.incomes.update(current.id, input) : await client.incomes.create(input);
      setSaved(current);
      for (const documentId of removedDocumentIds) {
        await client.incomes.deleteDocument(current.id, documentId);
      }
      if (removedDocumentIds.length > 0) setRemovedDocumentIds([]);
      if (file) {
        await client.incomes.uploadDocument(current.id, file, file.name);
        setFile(null);
      }
      onSaved(await client.incomes.get(current.id), created);
    } catch (failure) {
      if (current) {
        // Przychód już istnieje: kolejny zapis go poprawi, a nie doda drugi.
        const fresh = await client.incomes.get(current.id).catch(() => current);
        setSaved(fresh);
      }
      setError(formatApiError(failure, "Nie udało się zapisać przychodu."));
    } finally {
      setWorking(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !working) onClose();
      }}
      title={income ? "Popraw przychód" : "Dodaj przychód"}
      description="Przepisz dane z faktury sprzedaży albo innego dokumentu i dodaj jego plik."
      className="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" size="sm" disabled={working} onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" size="sm" type="submit" form={formId} disabled={working}>
            {working ? "Zapisywanie…" : income ? "Zapisz zmiany" : "Dodaj przychód"}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
        {error ? <Banner tone="danger" message={error} /> : null}

        <DocumentField
          documents={saved?.documents ?? []}
          removedIds={removedDocumentIds}
          file={file}
          busy={working}
          hint="Faktura sprzedaży, umowa albo wyciąg"
          onRemove={(documentId) => setRemovedDocumentIds((previous) => [...previous, documentId])}
          onFileChange={setFile}
        />

        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label="Klient"
            placeholder="Np. Beta sp. z o.o."
            value={form.customerName}
            maxLength={200}
            required
            onChange={(event) => update("customerName", event.target.value)}
          />
          <TextField
            label="NIP klienta"
            hint="Opcjonalnie, z faktury"
            inputMode="numeric"
            value={form.customerTaxId}
            maxLength={40}
            onChange={(event) => update("customerTaxId", event.target.value)}
          />
          <TextField
            label="Numer dokumentu"
            placeholder="Np. FS/12/2026"
            value={form.documentNumber}
            maxLength={100}
            onChange={(event) => update("documentNumber", event.target.value)}
          />
          <TextField
            label="Data dokumentu"
            type="date"
            value={form.documentDate}
            required
            onChange={(event) => update("documentDate", event.target.value)}
          />
          <Select label="Jednostka" value={form.unitId} onChange={(event) => update("unitId", event.target.value)}>
            <option value="">Wybierz jednostkę</option>
            {orderedUnits.map(({ unit, depth }) => (
              <option key={unit.id} value={unit.id}>
                {`${"  ".repeat(depth)}${unit.name}`}
              </option>
            ))}
          </Select>
          <Select
            label="Kategoria"
            value={form.categoryId}
            hint={categoryOptions.length === 0 ? "Brak kategorii przychodów. Dodaj je w Ustawieniach." : undefined}
            onChange={(event) => update("categoryId", event.target.value)}
          >
            <option value="">Wybierz kategorię</option>
            {categoryOptions.map((category) => (
              <option key={category.id} value={category.id}>
                {category.active ? category.name : `${category.name} (wyłączona)`}
              </option>
            ))}
          </Select>
          <ProjectSelect
            client={client}
            value={form.projectId}
            saved={saved?.project ?? null}
            hint="Opcjonalnie, do rentowności projektów"
            onChange={(projectId) => update("projectId", projectId)}
          />
        </div>

        <AmountFields
          value={form.amounts}
          onChange={(change) => setForm((previous) => ({ ...previous, amounts: change(previous.amounts) }))}
          hint={
            form.amounts.currency !== "PLN"
              ? "Kurs średni NBP z ostatniego dnia roboczego przed datą dokumentu dobierze się sam przy zapisie."
              : undefined
          }
        />

        <TextArea
          label="Opis"
          hint="Np. „Wdrożenie systemu, etap 1”"
          rows={2}
          maxLength={1000}
          value={form.description}
          onChange={(event) => update("description", event.target.value)}
        />
      </form>
    </Dialog>
  );
}
