"use client";

import type { FynraFinanceClient, InboxItem, InboxListQuery, InboxStatus } from "@fynrafinance/client";
import { Badge, Banner, Button, Card, EmptyState, Skeleton, cn, useToast } from "@monorise-team/ui";
import { Archive, ArchiveRestore, Bell, CheckCheck, Mail, MailOpen } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { BUDGET_LEVEL_TONES } from "../budget-ui";
import { formatApiError, formatDateTime } from "../expense-ui";
import { useCursorPages } from "./use-load";

const INBOX_PAGE_MESSAGES = {
  first: "Nie udało się wczytać skrzynki.",
  more: "Nie udało się wczytać kolejnych wpisów.",
};

/**
 * Widok „Skrzynka”: ostrzeżenia o budżetach (80% i 100%) zalogowanej osoby. Kliknięcie wpisu oznacza go
 * jako przeczytany i otwiera kartę budżetu; wpisy można archiwizować i przywracać.
 */
export function InboxView({
  client,
  version,
  unreadCount,
  onUnreadChanged,
  onOpenBudget,
}: {
  client: FynraFinanceClient;
  version: number;
  unreadCount: number;
  /** Po zmianie stanu wpisów: nowa liczba nieprzeczytanych albo `null`, gdy trzeba ją pobrać. */
  onUnreadChanged: (count: number | null) => void;
  onOpenBudget: (budgetId: string) => void;
}) {
  const toast = useToast();
  const [status, setStatus] = useState<InboxStatus>("active");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const query = useMemo<InboxListQuery>(() => ({ status, limit: 30 }), [status]);
  const load = useCallback((value: InboxListQuery) => client.inbox.list(value), [client]);
  const pages = useCursorPages<InboxItem, InboxListQuery>(load, query, version, INBOX_PAGE_MESSAGES);

  const updateItem = async (item: InboxItem, input: { read?: boolean; archived?: boolean }, success?: string) => {
    setBusyId(item.id);
    setActionError(null);
    try {
      const updated = await client.inbox.update(item.id, input);
      const leavesList = input.archived !== undefined;
      pages.setItems((items) =>
        leavesList
          ? items.filter((entry) => entry.id !== item.id)
          : items.map((entry) => (entry.id === item.id ? updated : entry)),
      );
      onUnreadChanged(null);
      if (success) toast.toast({ tone: "neutral", title: success });
      return updated;
    } catch (failure) {
      setActionError(formatApiError(failure, "Nie udało się zmienić wpisu."));
      return null;
    } finally {
      setBusyId(null);
    }
  };

  const handleOpen = (item: InboxItem) => {
    if (item.readAt === null) {
      pages.setItems((items) =>
        items.map((entry) => (entry.id === item.id ? { ...entry, readAt: new Date().toISOString() } : entry)),
      );
      void client.inbox.update(item.id, { read: true }).finally(() => onUnreadChanged(null));
    }
    if (item.budgetAlert) onOpenBudget(item.budgetAlert.budgetId);
  };

  const handleMarkAll = async () => {
    setMarkingAll(true);
    setActionError(null);
    try {
      const summary = await client.inbox.markAllRead();
      const now = new Date().toISOString();
      pages.setItems((items) => items.map((entry) => (entry.readAt ? entry : { ...entry, readAt: now })));
      onUnreadChanged(summary.unreadCount);
      toast.toast({ tone: "success", title: "Wszystko przeczytane." });
    } catch (failure) {
      setActionError(formatApiError(failure, "Nie udało się oznaczyć wpisów jako przeczytanych."));
    } finally {
      setMarkingAll(false);
    }
  };

  const items = pages.items;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="flex items-center gap-2 text-xl font-semibold text-text-primary">
            Skrzynka
            {unreadCount > 0 ? <Badge tone="accent">{unreadCount}</Badge> : null}
          </h1>
          <p className="text-sm text-text-secondary">
            Ostrzeżenia, gdy budżet Twojej jednostki dojdzie do 80% albo 100%. Te same wiadomości przychodzą e-mailem.
          </p>
        </div>
        {status === "active" && unreadCount > 0 ? (
          <Button
            variant="secondary"
            size="sm"
            icon={<CheckCheck aria-hidden />}
            disabled={markingAll}
            onClick={() => void handleMarkAll()}
          >
            {markingAll ? "Oznaczanie…" : "Oznacz wszystkie jako przeczytane"}
          </Button>
        ) : null}
      </div>

      <Card surface="middle" className="flex flex-col gap-4 p-5">
        <div className="flex gap-1" role="group" aria-label="Wpisy">
          {(["active", "archived"] as const).map((value) => (
            <Button
              key={value}
              variant={status === value ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={status === value}
              onClick={() => setStatus(value)}
            >
              {value === "active" ? "Bieżące" : "Archiwum"}
            </Button>
          ))}
        </div>

        {actionError ? <Banner tone="danger" message={actionError} onDismiss={() => setActionError(null)} /> : null}
        {pages.error && (!items || items.length === 0) ? <Banner tone="danger" message={pages.error} /> : null}
        {!items && !pages.error ? (
          <div className="flex flex-col gap-2" aria-busy="true" aria-label="Wczytywanie skrzynki">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        ) : null}
        {items && items.length === 0 && !pages.error ? (
          <EmptyState
            icon={<Bell aria-hidden />}
            title={status === "active" ? "Nic nowego" : "Archiwum jest puste"}
            description={
              status === "active"
                ? "Gdy budżet Twojej jednostki dojdzie do 80% albo 100%, ostrzeżenie pojawi się tutaj."
                : "Zarchiwizowane wpisy zobaczysz tutaj."
            }
          />
        ) : null}

        {items && items.length > 0 ? (
          <ul className="-mx-2 flex flex-col">
            {items.map((item) => (
              <li key={item.id}>
                <InboxRow
                  item={item}
                  busy={busyId === item.id}
                  onOpen={() => handleOpen(item)}
                  onToggleRead={() => void updateItem(item, { read: item.readAt === null })}
                  onToggleArchive={() =>
                    void updateItem(
                      item,
                      { archived: item.archivedAt === null },
                      item.archivedAt === null ? "Przeniesiono do archiwum." : "Przywrócono z archiwum.",
                    )
                  }
                />
              </li>
            ))}
          </ul>
        ) : null}
        {pages.hasMore ? (
          <div className="flex justify-center">
            <Button variant="secondary" size="sm" disabled={pages.loadingMore} onClick={() => void pages.loadMore()}>
              {pages.loadingMore ? "Wczytywanie…" : "Pokaż więcej"}
            </Button>
          </div>
        ) : null}
      </Card>
    </div>
  );
}

function InboxRow({
  item,
  busy,
  onOpen,
  onToggleRead,
  onToggleArchive,
}: {
  item: InboxItem;
  busy: boolean;
  onOpen: () => void;
  onToggleRead: () => void;
  onToggleArchive: () => void;
}) {
  const unread = item.readAt === null;
  const threshold = item.budgetAlert?.threshold ?? null;
  return (
    <div className="mr-row flex items-start gap-2 px-2 py-2.5 hover:bg-row-hover">
      <span
        className={cn("mt-1.5 size-2 shrink-0 rounded-full", unread ? "bg-accent" : "bg-transparent")}
        aria-hidden
      />
      <button
        type="button"
        onClick={onOpen}
        className="mr-press flex min-w-0 flex-1 flex-col gap-0.5 text-left outline-none"
      >
        <span className="flex min-w-0 items-start gap-2">
          <span
            className={cn(
              "min-w-0 text-sm break-words",
              unread ? "font-semibold text-text-primary" : "text-text-primary",
            )}
          >
            {item.title}
          </span>
          {threshold !== null ? (
            <Badge tone={threshold >= 100 ? BUDGET_LEVEL_TONES.over : BUDGET_LEVEL_TONES.warning}>{threshold}%</Badge>
          ) : null}
        </span>
        <span className="text-xs text-text-secondary">{item.body}</span>
        <span className="text-xs text-text-tertiary tabular-nums">{formatDateTime(item.createdAt)}</span>
      </button>
      <span className="flex shrink-0 gap-1">
        {item.archivedAt === null ? (
          <Button
            variant="ghost"
            size="xs"
            icon={unread ? <MailOpen aria-hidden /> : <Mail aria-hidden />}
            iconOnly
            disabled={busy}
            aria-label={unread ? `Oznacz jako przeczytane: ${item.title}` : `Oznacz jako nieprzeczytane: ${item.title}`}
            title={unread ? "Oznacz jako przeczytane" : "Oznacz jako nieprzeczytane"}
            onClick={onToggleRead}
          />
        ) : null}
        <Button
          variant="ghost"
          size="xs"
          icon={item.archivedAt === null ? <Archive aria-hidden /> : <ArchiveRestore aria-hidden />}
          iconOnly
          disabled={busy}
          aria-label={item.archivedAt === null ? `Archiwizuj: ${item.title}` : `Przywróć: ${item.title}`}
          title={item.archivedAt === null ? "Archiwizuj" : "Przywróć"}
          onClick={onToggleArchive}
        />
      </span>
    </div>
  );
}
