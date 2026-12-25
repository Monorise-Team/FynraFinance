import "server-only";
import {
  coreEvents,
  createEventConsumer,
  createEventFeedPoller,
  defineEventCatalog,
  hirahrEvents,
  kivotasksEvents,
  type EventConsumer,
  type EventEnvelope,
  type EventFeedPoller,
  type EventHandler,
  type EventHandlers,
  type FeedPage,
} from "@monorise-team/events";
import type { CoreClient } from "@monorise-team/sdk";
import { FYNRAFINANCE_PERMISSIONS } from "@fynrafinance/contracts";
import type { Tx } from "@fynrafinance/db";
import { config } from "./config";
import { getMachineCoreClient } from "./core";
import { invalidateDirectoryCache } from "./core-directory";
import { shouldSkipCompany, wakeDataDeletions } from "./data-deletions";
import { wakeDataExports } from "./data-exports";
import { getDb } from "./db";
import { saveKivotasksProject, saveLaborCostMonthPart, type LaborCostEventTx } from "./labor-cost-events";
import { enqueueMonoriseInvoice } from "./monorise-invoices";
import { invalidatePermissionCache } from "./permissions";
import { removePersonInTx } from "./person-removals";

const CORE_EVENT_CONSUMER_NAME = "fynrafinance";
const CORE_FEED_CURSOR_ID = "core";
const DEFAULT_FEED_LIMIT = 100;

/** Minimalny podzbiór klienta transakcji potrzebny odbiorcy zdarzeń (ułatwia wstrzyknięcie atrapy w testach). */
export interface EventFeedTx {
  $executeRaw?: Tx["$executeRaw"];
  $queryRaw?: Tx["$queryRaw"];
  processedEvent: {
    findUnique(args: { where: { consumer_eventId: { consumer: string; eventId: string } } }): Promise<unknown | null>;
    create(args: { data: { consumer: string; eventId: string; processedAt: Date } }): Promise<unknown>;
  };
}

/** Minimalny podzbiór klienta bazy danych potrzebny kanałowi zdarzeń Core (bez danych firmowych i bez RLS). */
export interface EventFeedDb {
  $transaction<R>(fn: (tx: EventFeedTx) => Promise<R>): Promise<R>;
  eventFeedCursor: {
    findUnique(args: { where: { id: string } }): Promise<{ sequence: string } | null>;
    upsert(args: {
      where: { id: string };
      create: { id: string; sequence: string };
      update: { sequence: string };
    }): Promise<unknown>;
  };
}

export interface CreateCoreEventPollerOptions {
  db?: EventFeedDb;
  core?: Pick<CoreClient, "listProductEvents">;
  fetchPage?: (after: string | null, limit: number) => Promise<FeedPage>;
  intervalMs?: number;
  onError?: (error: unknown) => void;
}

/** Zdarzenia Core oraz produktów, z których korzysta raport kosztów pracy (ADR-0128). */
const FYNRAFINANCE_FEED_CATALOG = defineEventCatalog([
  ...coreEvents.definitions,
  ...kivotasksEvents.definitions,
  ...hirahrEvents.definitions,
]);

type FynraFinanceEventHandlers = EventHandlers<typeof FYNRAFINANCE_FEED_CATALOG.definitions, EventFeedTx>;

function requireRawTx(tx: EventFeedTx): LaborCostEventTx {
  if (!tx.$executeRaw || !tx.$queryRaw) {
    throw new Error("Klient transakcji kanału zdarzeń nie udostępnia zapytań SQL");
  }
  return { $executeRaw: tx.$executeRaw.bind(tx), $queryRaw: tx.$queryRaw.bind(tx) };
}

/** Spóźnione zdarzenie nie może odtworzyć danych firmy, które usunięto po końcu umowy (K-26, ADR-0120). */
function skipRemovedCompanies(handlers: FynraFinanceEventHandlers): FynraFinanceEventHandlers {
  const guarded = Object.entries(handlers).map(([type, handler]) => {
    const run = handler as EventHandler<EventEnvelope, EventFeedTx>;
    const guardedRun: typeof run = async (event, context) => {
      if (await shouldSkipCompany(context.tx, event.organizationId)) return;
      await run(event, context);
    };
    return [type, guardedRun];
  });
  return Object.fromEntries(guarded) as FynraFinanceEventHandlers;
}

/** Migawka uprawnień zawiera drzewo jednostek firmy, dlatego po jego zmianie nie może czekać na swój termin. */
function forgetUnits(organizationId: string | null): void {
  if (!organizationId) return;
  invalidatePermissionCache({ organizationId });
  invalidateDirectoryCache(organizationId);
}

/**
 * Tworzy idempotentnego odbiorcę zdarzeń z MonoriseCore (`@monorise-team/events`).
 * Zapisuje przetworzone identyfikatory w `processed_events`:
 * - `organization.permissions.changed`: natychmiast unieważnia pamięć podręczną migawek uprawnień dla firmy i konta,
 * - `organization.employee.anonymized` (K-26, ADR-0120): usuwa dane osoby i zapisuje zlecenie do potwierdzenia w Core,
 * - `organization.data_export.requested` i `organization.data_deletion.requested` (K-26, ADR-0120): tylko budzą pętlę,
 *   która odbiera zlecenie z Core,
 * - `organization.unit.*`: zapomina jednostki i uprawnienia firmy, żeby nową jednostkę dało się od razu wybrać,
 * - `billing.invoice.created` (K-20, ADR-0127): dopisuje fakturę za Monorise do kolejki, z której robi się wydatek,
 * - `kivotasks.project.changed` (K-19, ADR-0128): zapisuje nazwę i stan projektu,
 * - `hirahr.labor_cost.month_published` (K-19, ADR-0128): zapisuje sumy kosztów pracy za miesiąc.
 *
 * Zdarzenia firmy, której dane usunięto po końcu umowy, są pomijane (`skipRemovedCompanies`).
 */
export function createCoreEventConsumer(db: EventFeedDb): EventConsumer {
  return createEventConsumer<EventFeedTx, typeof FYNRAFINANCE_FEED_CATALOG.definitions>({
    consumer: CORE_EVENT_CONSUMER_NAME,
    catalog: FYNRAFINANCE_FEED_CATALOG,
    transaction: (work) => db.$transaction(work),
    processed: {
      isProcessed: async (tx, consumer, eventId) =>
        Boolean(
          await tx.processedEvent.findUnique({
            where: { consumer_eventId: { consumer, eventId } },
          }),
        ),
      markProcessed: async (tx, consumer, eventId, processedAt) => {
        await tx.processedEvent.create({
          data: { consumer, eventId, processedAt },
        });
      },
    },
    handlers: skipRemovedCompanies({
      "organization.unit.created": async (event) => forgetUnits(event.organizationId),
      "organization.unit.updated": async (event) => forgetUnits(event.organizationId),
      "organization.unit.archived": async (event) => forgetUnits(event.organizationId),
      "organization.permissions.changed": async (event) => {
        invalidatePermissionCache({
          organizationId: event.organizationId ?? undefined,
          accountId: event.resourceId,
        });
      },
      "organization.data_export.requested": async () => wakeDataExports(),
      "organization.data_deletion.requested": async () => wakeDataDeletions(),
      "billing.invoice.created": async (event, { tx }) => {
        if (!event.organizationId || event.source !== "core" || event.resourceType !== "invoice") return;
        if (!tx.$executeRaw) throw new Error("Klient transakcji kanału zdarzeń nie pozwala dopisać faktury do kolejki");
        await enqueueMonoriseInvoice(
          { $executeRaw: tx.$executeRaw.bind(tx) },
          { invoiceId: event.resourceId, organizationId: event.organizationId },
        );
      },
      "organization.employee.anonymized": async (event, { tx }) => {
        if (!event.organizationId || event.source !== "core" || event.resourceType !== "employee") return;
        await removePersonInTx(requireRawTx(tx), {
          requestId: event.data.requestId,
          organizationId: event.organizationId,
          employeeId: event.resourceId,
          accountId: event.data.accountId,
        });
        invalidateDirectoryCache(event.organizationId);
        if (event.data.accountId) {
          invalidatePermissionCache({
            organizationId: event.organizationId,
            accountId: event.data.accountId,
          });
        }
      },
      "kivotasks.project.changed": (event, { tx }) => saveKivotasksProject(requireRawTx(tx), event),
      "hirahr.labor_cost.month_published": (event, { tx }) => saveLaborCostMonthPart(requireRawTx(tx), event),
    }),
  });
}

/**
 * Tworzy poller pobierający numerowany kanał zdarzeń produktu `fynrafinance` z MonoriseCore
 * (`GET /core/v1/products/fynrafinance/events`) i zapisujący kursor w tabeli `event_feed_cursors`.
 */
export function createCoreEventPoller(options: CreateCoreEventPollerOptions = {}): EventFeedPoller {
  const db = options.db ?? getDb();
  const consumer = createCoreEventConsumer(db);
  const fetchPage =
    options.fetchPage ??
    ((after: string | null, limit: number) => {
      const core = options.core ?? getMachineCoreClient();
      return core.listProductEvents({
        path: { productKey: FYNRAFINANCE_PERMISSIONS.product },
        query: { ...(after ? { cursor: after } : {}), limit },
      });
    });

  return createEventFeedPoller({
    consumer,
    cursor: {
      load: async () => {
        const row = await db.eventFeedCursor.findUnique({ where: { id: CORE_FEED_CURSOR_ID } });
        return row?.sequence ?? null;
      },
      save: async (sequence) => {
        await db.eventFeedCursor.upsert({
          where: { id: CORE_FEED_CURSOR_ID },
          create: { id: CORE_FEED_CURSOR_ID, sequence },
          update: { sequence },
        });
      },
    },
    fetchPage,
    limit: DEFAULT_FEED_LIMIT,
    ...(options.intervalMs !== undefined
      ? { intervalMs: options.intervalMs }
      : config.eventFeedIntervalMs > 0
        ? { intervalMs: config.eventFeedIntervalMs }
        : {}),
    onError:
      options.onError ??
      ((error) => {
        console.error("Błąd podczas pobierania zdarzeń z MonoriseCore:", error);
      }),
  });
}

// Strażnik „jeden poller na proces” we wspólnym obiekcie procesu (osobne kopie modułów w Next.js, HMR)
const processGlobal = globalThis as typeof globalThis & { __fynrafinanceStopCoreEventPolling?: (() => void) | null };

/**
 * Uruchamia cykliczne odpytywanie kanału zdarzeń Core raz na proces, gdy `config.eventFeedIntervalMs > 0`.
 * Zwraca funkcję zatrzymującą odpytywanie.
 */
export function startCoreEventPolling(options: CreateCoreEventPollerOptions = {}): () => void {
  if (processGlobal.__fynrafinanceStopCoreEventPolling) {
    return processGlobal.__fynrafinanceStopCoreEventPolling;
  }

  const intervalMs = options.intervalMs ?? config.eventFeedIntervalMs;
  if (intervalMs <= 0) {
    return () => {};
  }

  const poller = createCoreEventPoller({ ...options, intervalMs });
  const stop = poller.start();
  const wrappedStop = () => {
    stop();
    if (processGlobal.__fynrafinanceStopCoreEventPolling === wrappedStop) {
      processGlobal.__fynrafinanceStopCoreEventPolling = null;
    }
  };
  processGlobal.__fynrafinanceStopCoreEventPolling = wrappedStop;
  return wrappedStop;
}
