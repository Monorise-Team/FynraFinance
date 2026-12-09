"use client";

import type { ExpenseListItem, ExpenseListQuery, FynraFinanceClient } from "@fynrafinance/client";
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

interface PagesState {
  key: string;
  items: ExpenseListItem[];
  nextCursor: string | null;
  error: string | null;
}

/**
 * Lista wydatków z kursorem: pierwsza strona przy każdej zmianie zapytania albo `version`,
 * kolejne przyciskiem „Pokaż więcej”.
 */
export function useExpensePages(client: FynraFinanceClient, query: ExpenseListQuery, version: number) {
  const key = `${JSON.stringify(query)}#${version}`;
  const [state, setState] = useState<PagesState | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    let cancelled = false;
    client.expenses.list(query).then(
      (page) => {
        if (!cancelled) setState({ key, items: page.items, nextCursor: page.nextCursor, error: null });
      },
      (failure: unknown) => {
        if (!cancelled) {
          setState({
            key,
            items: [],
            nextCursor: null,
            error: formatApiError(failure, "Nie udało się wczytać wydatków."),
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
    // `key` zawiera całe zapytanie, więc obiekt `query` nie musi być stabilny.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, key]);

  const current = state && state.key === key ? state : null;

  const loadMore = useCallback(async () => {
    if (!current?.nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await client.expenses.list({ ...query, cursor: current.nextCursor });
      setState((previous) =>
        previous && previous.key === key
          ? { ...previous, items: [...previous.items, ...page.items], nextCursor: page.nextCursor }
          : previous,
      );
    } catch (failure) {
      setState((previous) =>
        previous && previous.key === key
          ? { ...previous, error: formatApiError(failure, "Nie udało się wczytać kolejnych wydatków.") }
          : previous,
      );
    } finally {
      setLoadingMore(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, key, current?.nextCursor]);

  return {
    items: current?.items ?? null,
    error: current?.error ?? null,
    hasMore: Boolean(current?.nextCursor),
    loadingMore,
    loadMore,
  };
}
