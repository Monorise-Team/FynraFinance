"use client";

import type {
  Capabilities,
  FynraFinanceClient,
  IncomeCategory,
  IncomeListItem,
  IncomeListQuery,
  Unit,
} from "@fynrafinance/client";
import { Banner, Button, Card, EmptyState, Select, Skeleton, TextField, cn } from "@monorise-team/ui";
import { HandCoins, Paperclip, Plus } from "lucide-react";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { canSeeIncomes } from "../app-views";
import { formatDate, formatMoney, orderUnitsAsTree } from "../expense-ui";
import { useCursorPages } from "./use-load";

const INCOME_PAGE_MESSAGES = {
  first: "Nie udało się wczytać przychodów.",
  more: "Nie udało się wczytać kolejnych przychodów.",
};

/**
 * Widok „Przychody”: faktury sprzedaży i inne wpływy z jednostek, które osoba widzi, z filtrami
 * jednostki (z zespołami), kategorii i miesiąca. Księgowość dodaje przychody przyciskiem.
 */
export function IncomesView({
  client,
  capabilities,
  units,
  categories,
  version,
  onAdd,
  onOpen,
}: {
  client: FynraFinanceClient;
  capabilities: Capabilities;
  units: readonly Unit[];
  categories: readonly IncomeCategory[];
  version: number;
  onAdd: () => void;
  onOpen: (incomeId: string) => void;
}) {
  const [unitId, setUnitId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [month, setMonth] = useState("");
  const orderedUnits = useMemo(() => orderUnitsAsTree(units), [units]);
  const allowed = canSeeIncomes(capabilities);
  const canAdd = capabilities.manageEntries;

  const query = useMemo<IncomeListQuery>(
    () => ({
      ...(unitId ? { unitId } : {}),
      ...(categoryId ? { categoryId } : {}),
      ...(/^\d{4}-\d{2}$/.test(month) ? { month } : {}),
      limit: 30,
    }),
    [unitId, categoryId, month],
  );
  const load = useCallback(
    (value: IncomeListQuery) =>
      allowed ? client.incomes.list(value) : Promise.resolve({ items: [], nextCursor: null }),
    [client, allowed],
  );
  const pages = useCursorPages<IncomeListItem, IncomeListQuery>(load, query, version, INCOME_PAGE_MESSAGES);
  const filtered = Boolean(unitId || categoryId || month);

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-text-primary">Przychody</h1>
        <p className="text-sm text-text-secondary">
          {canAdd
            ? "Faktury sprzedaży, dotacje i inne wpływy według jednostek. Przychody wpisuje księgowość, bez akceptacji."
            : "Faktury sprzedaży, dotacje i inne wpływy Twoich jednostek."}
        </p>
      </div>
      {allowed && canAdd ? (
        <Button variant="primary" size="sm" icon={<Plus aria-hidden />} onClick={onAdd}>
          Dodaj przychód
        </Button>
      ) : null}
    </div>
  );

  if (!allowed) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <Card surface="middle" className="p-6">
          <EmptyState
            icon={<HandCoins aria-hidden />}
            title="Nie masz dostępu do przychodów"
            description="Przychody widzą kierownicy z dostępem do raportów i księgowość. Dostęp włącza Owner firmy."
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {header}
      <Card surface="middle" className="flex flex-col gap-4 p-5">
        <div className="grid gap-3 sm:grid-cols-3">
          <Select label="Jednostka" value={unitId} onChange={(event) => setUnitId(event.target.value)}>
            <option value="">Wszystkie</option>
            {orderedUnits.map(({ unit, depth }) => (
              <option key={unit.id} value={unit.id}>
                {`${"  ".repeat(depth)}${unit.name}`}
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
        <IncomeList
          items={pages.items}
          error={pages.error}
          hasMore={pages.hasMore}
          loadingMore={pages.loadingMore}
          onOpen={onOpen}
          onLoadMore={() => void pages.loadMore()}
          empty={
            <EmptyState
              icon={<HandCoins aria-hidden />}
              title="Brak przychodów"
              description={
                filtered
                  ? "Żaden przychód nie pasuje do filtrów. Zmień je albo wyczyść."
                  : canAdd
                    ? "Dodaj pierwszy przychód: fakturę sprzedaży, dotację albo odsetki, z jednostką i kategorią."
                    : "Gdy księgowość wpisze przychody Twoich jednostek, pojawią się tutaj."
              }
              action={
                filtered ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setUnitId("");
                      setCategoryId("");
                      setMonth("");
                    }}
                  >
                    Wyczyść filtry
                  </Button>
                ) : canAdd ? (
                  <Button variant="primary" size="sm" icon={<Plus aria-hidden />} onClick={onAdd}>
                    Dodaj przychód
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

function IncomeList({
  items,
  error,
  hasMore,
  loadingMore,
  empty,
  onOpen,
  onLoadMore,
}: {
  items: readonly IncomeListItem[] | null;
  error: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  empty: ReactNode;
  onOpen: (incomeId: string) => void;
  onLoadMore: () => void;
}) {
  if (error && (!items || items.length === 0)) {
    return <Banner tone="danger" message={error} />;
  }
  if (!items) {
    return (
      <div className="flex flex-col gap-2" aria-busy="true" aria-label="Wczytywanie przychodów">
        <Skeleton className="h-14" />
        <Skeleton className="h-14" />
        <Skeleton className="h-14" />
      </div>
    );
  }
  if (items.length === 0) {
    return <>{empty}</>;
  }
  return (
    <div className="flex flex-col gap-3">
      {error ? <Banner tone="danger" message={error} /> : null}
      <ul className="-mx-2 flex flex-col">
        {items.map((income) => (
          <li key={income.id}>
            <IncomeRow income={income} onOpen={onOpen} />
          </li>
        ))}
      </ul>
      {hasMore ? (
        <div className="flex justify-center">
          <Button variant="secondary" size="sm" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? "Wczytywanie…" : "Pokaż więcej"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function IncomeRow({ income, onOpen }: { income: IncomeListItem; onOpen: (incomeId: string) => void }) {
  const details = [income.categoryName, income.unitName, formatDate(income.documentDate)].filter(
    (part): part is string => Boolean(part) && part !== "—",
  );
  const showPln = income.currency !== "PLN" && income.grossAmountPln !== null;
  return (
    <button
      type="button"
      onClick={() => onOpen(income.id)}
      className="mr-row mr-press flex w-full items-start justify-between gap-3 px-2 py-2.5 text-left outline-none hover:bg-row-hover focus-visible:bg-row-hover"
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium text-text-primary">{income.customerName}</span>
          {income.documentNumber ? (
            <span className="shrink-0 text-xs text-text-tertiary">{income.documentNumber}</span>
          ) : null}
          {income.documentsCount > 0 ? (
            <Paperclip className="size-3.5 shrink-0 text-text-tertiary" aria-label="Z dokumentem" />
          ) : null}
        </span>
        <span className="truncate text-xs text-text-secondary">{details.join(" · ")}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-0.5">
        <span className="text-sm font-medium text-text-primary tabular-nums">
          {formatMoney(income.grossAmount, income.currency)}
        </span>
        <span className={cn("text-xs tabular-nums", income.needsExchangeRate ? "text-warning" : "text-text-tertiary")}>
          {income.needsExchangeRate
            ? "Brak kursu"
            : showPln
              ? `${formatMoney(income.grossAmountPln)} · netto ${formatMoney(income.netAmountPln)}`
              : `netto ${formatMoney(income.netAmount, income.currency)}`}
        </span>
      </span>
    </button>
  );
}
