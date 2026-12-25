"use client";

import {
  EXPENSE_STATUSES,
  type Capabilities,
  type ExpenseCategory,
  type ExpenseListQuery,
  type ExpenseStatus,
  type FynraFinanceClient,
  type Unit,
} from "@fynrafinance/client";
import { Button, Card, EmptyState, Select, TextField } from "@monorise-team/ui";
import { FileArchive, Plus, Receipt, Wallet } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { EXPENSE_STATUS_LABELS, orderUnitsAsTree } from "../expense-ui";
import { ExpenseList } from "./ExpenseList";
import { InvoicesToCompleteBanner } from "./InvoicesToCompleteBanner";
import { useExpensePages } from "./use-load";

/** Etykiety filtra stanu w liczbie mnogiej, np. „Do akceptacji”, „Odrzucone”. */
const STATUS_FILTER_LABELS: Record<ExpenseStatus, string> = {
  DRAFT: "Szkice",
  SUBMITTED: "Do akceptacji",
  APPROVED: "Zaakceptowane",
  REJECTED: "Odrzucone",
  SETTLED: "Rozliczone",
};

/** Filtr widoku „Wydatki”: stan wydatku, wszystkie albo faktury za Monorise do uzupełnienia (ADR-0127). */
export type ExpensesFilter = ExpenseStatus | "TO_COMPLETE" | "";

function ViewHeader({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-text-primary">{title}</h1>
        <p className="text-sm text-text-secondary">{description}</p>
      </div>
      {action}
    </div>
  );
}

/** Widok „Moje wydatki”: własne wydatki ze wszystkich stanów i przycisk „Dodaj wydatek”. */
export function MyExpensesView({
  client,
  capabilities,
  firstName,
  version,
  onAdd,
  onOpen,
  onShowInvoices,
}: {
  client: FynraFinanceClient;
  capabilities: Capabilities;
  firstName: string;
  version: number;
  onAdd: () => void;
  onOpen: (expenseId: string) => void;
  onShowInvoices: () => void;
}) {
  const [status, setStatus] = useState<ExpenseStatus | "">("");
  const query = useMemo<ExpenseListQuery>(
    () => ({ scope: "mine", ...(status ? { status } : {}), limit: 30 }),
    [status],
  );
  const pages = useExpensePages(client, query, version);

  return (
    <div className="flex flex-col gap-5">
      <ViewHeader
        title="Moje wydatki"
        description="Faktury i paragony, za które płacisz w imieniu firmy. Złożony wydatek trafia do akceptacji kierownika."
        action={
          capabilities.submitExpenses ? (
            <Button variant="primary" size="sm" icon={<Plus aria-hidden />} onClick={onAdd}>
              Dodaj wydatek
            </Button>
          ) : null
        }
      />
      {capabilities.completeInvoices ? (
        <InvoicesToCompleteBanner client={client} version={version} onShow={onShowInvoices} />
      ) : null}
      <Card surface="middle" className="flex flex-col gap-4 p-5">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-48">
            <Select
              label="Stan"
              value={status}
              onChange={(event) => setStatus(event.target.value as ExpenseStatus | "")}
            >
              <option value="">Wszystkie</option>
              {EXPENSE_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {STATUS_FILTER_LABELS[value]}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <ExpenseList
          items={pages.items}
          error={pages.error}
          hasMore={pages.hasMore}
          loadingMore={pages.loadingMore}
          showAuthor={false}
          onOpen={onOpen}
          onLoadMore={() => void pages.loadMore()}
          empty={
            <EmptyState
              icon={<Wallet aria-hidden />}
              title={status ? `Brak wydatków w stanie „${EXPENSE_STATUS_LABELS[status]}”` : `Witaj, ${firstName}`}
              description={
                status
                  ? "Zmień filtr, żeby zobaczyć pozostałe wydatki."
                  : capabilities.submitExpenses
                    ? "Nie masz jeszcze wydatków. Dodaj pierwszy: zrób zdjęcie paragonu albo wybierz PDF faktury."
                    : "Nie masz wydatków. Dodawanie wydatków włącza Owner firmy (uprawnienie do składania wydatków)."
              }
              action={
                !status && capabilities.submitExpenses ? (
                  <Button variant="primary" size="sm" icon={<Plus aria-hidden />} onClick={onAdd}>
                    Dodaj wydatek
                  </Button>
                ) : undefined
              }
            />
          }
        />
      </Card>
    </div>
  );
}

/** Czy osoba widzi wydatki innych (akceptacja, podgląd albo księgowanie). */
export function canSeeTeamExpenses(capabilities: Capabilities): boolean {
  return capabilities.readExpenses || capabilities.approveExpenses || capabilities.manageEntries;
}

/**
 * Widok „Wydatki”: wydatki z jednostek, które osoba widzi, z filtrami stanu, jednostki, kategorii
 * i miesiąca. Kierownik startuje od wydatków czekających na akceptację.
 */
export function ExpensesView({
  client,
  capabilities,
  units,
  categories,
  version,
  initialStatus,
  onOpen,
  onExport,
}: {
  client: FynraFinanceClient;
  capabilities: Capabilities;
  units: readonly Unit[];
  categories: readonly ExpenseCategory[];
  version: number;
  initialStatus: ExpensesFilter;
  onOpen: (expenseId: string) => void;
  onExport: () => void;
}) {
  const [status, setStatus] = useState<ExpensesFilter>(initialStatus);
  const [unitId, setUnitId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [month, setMonth] = useState("");
  const orderedUnits = useMemo(() => orderUnitsAsTree(units), [units]);
  const allowed = canSeeTeamExpenses(capabilities);

  const query = useMemo<ExpenseListQuery>(
    () => ({
      scope: "all",
      ...(status === "TO_COMPLETE" ? { toComplete: "true" as const } : status ? { status } : {}),
      ...(unitId ? { unitId } : {}),
      ...(categoryId ? { categoryId } : {}),
      ...(/^\d{4}-\d{2}$/.test(month) ? { month } : {}),
      limit: 30,
    }),
    [status, unitId, categoryId, month],
  );
  const pages = useExpensePages(client, query, version);
  const filtered = Boolean(status || unitId || categoryId || month);
  const onlyStatus = !unitId && !categoryId && !month;
  const onlyApprovals = status === "SUBMITTED" && onlyStatus;
  const onlyToComplete = status === "TO_COMPLETE" && onlyStatus;

  if (!allowed) {
    return (
      <div className="flex flex-col gap-5">
        <ViewHeader title="Wydatki" description="Wydatki zespołów i oddziałów." />
        <Card surface="middle" className="p-6">
          <EmptyState
            icon={<Receipt aria-hidden />}
            title="Nie masz dostępu do wydatków innych osób"
            description="Ten widok jest dla kierowników, którzy akceptują wydatki, i dla księgowości. Swoje wydatki znajdziesz w „Moje wydatki”."
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <ViewHeader
        title="Wydatki"
        description={
          capabilities.manageEntries
            ? "Wydatki z Twoich jednostek: akceptacja, kursy walut i rozliczenie."
            : "Wydatki osób z Twoich jednostek. Szkice widzi tylko autor."
        }
        action={
          capabilities.manageEntries ? (
            <Button variant="outline" size="sm" icon={<FileArchive aria-hidden />} onClick={onExport}>
              Eksport dla biura
            </Button>
          ) : undefined
        }
      />
      {capabilities.completeInvoices && status !== "TO_COMPLETE" ? (
        <InvoicesToCompleteBanner
          client={client}
          version={version}
          onShow={() => {
            setStatus("TO_COMPLETE");
            setUnitId("");
            setCategoryId("");
            setMonth("");
          }}
        />
      ) : null}
      <Card surface="middle" className="flex flex-col gap-4 p-5">
        <div className="grid gap-3 sm:grid-cols-4">
          <Select label="Stan" value={status} onChange={(event) => setStatus(event.target.value as ExpensesFilter)}>
            <option value="">Wszystkie</option>
            {capabilities.completeInvoices ? <option value="TO_COMPLETE">Do uzupełnienia</option> : null}
            {EXPENSE_STATUSES.filter((value) => value !== "DRAFT").map((value) => (
              <option key={value} value={value}>
                {STATUS_FILTER_LABELS[value]}
              </option>
            ))}
          </Select>
          <Select label="Jednostka" value={unitId} onChange={(event) => setUnitId(event.target.value)}>
            <option value="">Wszystkie</option>
            {orderedUnits.map(({ unit, depth }) => (
              <option key={unit.id} value={unit.id}>
                {`${"\u00a0\u00a0".repeat(depth)}${unit.name}`}
              </option>
            ))}
          </Select>
          <Select label="Kategoria" value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
            <option value="">Wszystkie</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.active ? category.name : `${category.name} (wyłączona)`}
              </option>
            ))}
          </Select>
          <TextField
            label="Miesiąc dokumentu"
            type="month"
            value={month}
            onChange={(event) => setMonth(event.target.value)}
          />
        </div>
        <ExpenseList
          items={pages.items}
          error={pages.error}
          hasMore={pages.hasMore}
          loadingMore={pages.loadingMore}
          showAuthor
          onOpen={onOpen}
          onLoadMore={() => void pages.loadMore()}
          empty={
            <EmptyState
              icon={<Receipt aria-hidden />}
              title={
                onlyApprovals
                  ? "Nic nie czeka na akceptację"
                  : onlyToComplete
                    ? "Nic nie czeka na uzupełnienie"
                    : "Brak wydatków"
              }
              description={
                onlyApprovals
                  ? "Wszystko rozpatrzone. Zaakceptowane i odrzucone wydatki zobaczysz po wybraniu stanu „Wszystkie”."
                  : onlyToComplete
                    ? "Każda faktura za Monorise ma jednostkę i kategorię. Nowe same trafią do akceptacji."
                    : filtered
                      ? "Żaden wydatek nie pasuje do filtrów. Zmień je albo wybierz „Wszystkie”."
                      : "Gdy ktoś z Twoich jednostek złoży wydatek, pojawi się tutaj."
              }
              action={
                filtered ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setStatus("");
                      setUnitId("");
                      setCategoryId("");
                      setMonth("");
                    }}
                  >
                    {onlyApprovals || onlyToComplete ? "Pokaż wszystkie" : "Wyczyść filtry"}
                  </Button>
                ) : undefined
              }
            />
          }
        />
      </Card>
    </div>
  );
}
