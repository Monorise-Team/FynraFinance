"use client";

import type { ExpenseListQuery, FynraFinanceClient } from "@fynrafinance/client";
import { useCallback, useEffect, useState } from "react";
import { formatApiError } from "../expense-ui";

type Loaded<T> = { key: string; value: T } | { key: string; error: string };

/**
 * Wczytuje dane przy każdej zmianie `key`. Do czasu odpowiedzi zwraca `value: null` i `error: null`,
 * więc widok pokazuje szkielet ładowania; stara odpowiedź nigdy nie nadpisuje nowszej.
 */
export function useLoad<T>(
  load: () => Promise<T>,
  key: string,
  fallback: string,
): { value: T | null; error: string | null } {
  const [state, setState] = useState<Loaded<T> | null>(null);
  useEffect(() => {
    let cancelled = false;
    load().then(
      (value) => {
        if (!cancelled) setState({ key, value });
      },
      (failure: unknown) => {
        if (!cancelled) setState({ key, error: formatApiError(failure, fallback) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [load, key, fallback]);
  if (!state || state.key !== key) return { value: null, error: null };
  return "error" in state ? { value: null, error: state.error } : { value: state.value, error: null };
}

interface PagesState<T> {
  key: string;
  items: T[];
  nextCursor: string | null;
  error: string | null;
}

interface PageMessages {
  /** Komunikat, gdy nie uda się wczytać pierwszej strony. */
  first: string;
  /** Komunikat, gdy nie uda się wczytać kolejnej strony. */
  more: string;
}

/**
 * Lista z kursorem: pierwsza strona przy każdej zmianie zapytania albo `version`, kolejne przyciskiem
 * „Pokaż więcej”. `load` dostaje zapytanie z kursorem i zwraca stronę; `setItems` pozwala zmienić
 * wczytane pozycje bez ponownego pobierania (np. po oznaczeniu wpisu skrzynki jako przeczytanego).
 */
export function useCursorPages<T, Q extends object>(
  load: (query: Q & { cursor?: string }) => Promise<{ items: T[]; nextCursor: string | null }>,
  query: Q,
  version: number,
  messages: PageMessages,
) {
  const key = `${JSON.stringify(query)}#${version}`;
  const [state, setState] = useState<PagesState<T> | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    let cancelled = false;
    load(query).then(
      (page) => {
        if (!cancelled) setState({ key, items: page.items, nextCursor: page.nextCursor, error: null });
      },
      (failure: unknown) => {
        if (!cancelled) {
          setState({ key, items: [], nextCursor: null, error: formatApiError(failure, messages.first) });
        }
      },
    );
    return () => {
      cancelled = true;
    };
    // `key` zawiera całe zapytanie, więc obiekt `query` nie musi być stabilny.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, key]);

  const current = state && state.key === key ? state : null;

  const loadMore = useCallback(async () => {
    if (!current?.nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await load({ ...query, cursor: current.nextCursor });
      setState((previous) =>
        previous && previous.key === key
          ? { ...previous, items: [...previous.items, ...page.items], nextCursor: page.nextCursor }
          : previous,
      );
    } catch (failure) {
      setState((previous) =>
        previous && previous.key === key ? { ...previous, error: formatApiError(failure, messages.more) } : previous,
      );
    } finally {
      setLoadingMore(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, key, current?.nextCursor]);

  const setItems = useCallback(
    (update: (items: T[]) => T[]) => {
      setState((previous) =>
        previous && previous.key === key ? { ...previous, items: update(previous.items) } : previous,
      );
    },
    [key],
  );

  return {
    items: current?.items ?? null,
    error: current?.error ?? null,
    hasMore: Boolean(current?.nextCursor),
    loadingMore,
    loadMore,
    setItems,
  };
}

const EXPENSE_PAGE_MESSAGES: PageMessages = {
  first: "Nie udało się wczytać wydatków.",
  more: "Nie udało się wczytać kolejnych wydatków.",
};

/** Lista wydatków z kursorem (widoki „Moje wydatki” i „Wydatki”). */
export function useExpensePages(client: FynraFinanceClient, query: ExpenseListQuery, version: number) {
  const load = useCallback((value: ExpenseListQuery) => client.expenses.list(value), [client]);
  return useCursorPages(load, query, version, EXPENSE_PAGE_MESSAGES);
}
