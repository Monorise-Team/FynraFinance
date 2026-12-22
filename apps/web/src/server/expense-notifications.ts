import "server-only";
import { FYNRAFINANCE_PERMISSIONS, type Currency } from "@fynrafinance/contracts";
import { scopeOf, type PermissionSnapshot } from "@monorise-team/permissions";
import { CoreApiError, type CoreClient } from "@monorise-team/sdk";
import { config } from "./config";
import { getMachineCoreClient } from "./core";
import type { OrganizationDirectory } from "./core-directory";
import { CoreMachineTokenError } from "./core-machine";
import { scopeCoversUnit } from "./expenses-access";
import { getPermissionSnapshotForAccount } from "./permissions";

/** Kategoria e-maili MonoriseCore dla wydatków FynraFinance (ADR-0048, ADR-0111). */
export const FYNRAFINANCE_EXPENSES_NOTIFICATION_CATEGORY = "fynrafinance.expenses" as const;

/** Krótki limit czasu dla zlecenia e-maila w MonoriseCore (ms); wysyłka nie blokuje odpowiedzi API dłużej. */
export const DEFAULT_NOTIFICATION_TIMEOUT_MS = 3_000;

export type ExpenseDecision = "APPROVED" | "REJECTED";

export interface ExpenseNotificationMessage {
  readonly title: string;
  readonly body: string;
}

/** Dane wydatku potrzebne do treści e-maila. Kwota brutto w najmniejszej jednostce waluty. */
export interface ExpenseNotificationExpense {
  readonly id: string;
  readonly accountId: string;
  readonly unitId: string | null;
  readonly merchantName: string | null;
  readonly documentDate: string | null;
  readonly currency: Currency;
  readonly grossAmount: number;
  readonly submittedAt: string | null;
  readonly decidedAt: string | null;
  readonly rejectionReason: string | null;
}

export interface ExpenseNotificationOptions {
  core?: Pick<CoreClient, "sendNotification">;
  appUrl?: string;
  timeoutMs?: number;
  warn?: (message: string) => void;
  getPermissionSnapshot?: (target: { organizationId: string; accountId: string }) => Promise<PermissionSnapshot>;
}

/** Kwota w zwykłym zapisie, np. `1 230,00 zł` albo `45,90 €`. */
export function formatMoney(amountMinor: number, currency: Currency): string {
  return new Intl.NumberFormat("pl-PL", { style: "currency", currency }).format(amountMinor / 100);
}

/** Data dokumentu `RRRR-MM-DD` jako `7.12.2026`; pusty tekst, gdy daty brak. */
export function formatDocumentDate(date: string | null): string {
  if (!date) return "";
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return "";
  return `${day}.${String(month).padStart(2, "0")}.${year}`;
}

/** Adres widoku aplikacji, np. `http://fynrafinance.localhost:3700/#wydatki`; `null` przy złym adresie bazowym. */
export function buildExpenseActionUrl(appUrl: string, hash: "#wydatki" | "#moje-wydatki"): string | null {
  try {
    const parsed = new URL(appUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.origin}/${hash}`;
  } catch {
    return null;
  }
}

/**
 * Klucz idempotencji (`Idempotency-Key`): ponowienie tego samego żądania nie wyśle drugiego e-maila,
 * a ponowne złożenie wydatku (po wycofaniu albo odrzuceniu) ma nowy czas, więc dostaje nowy e-mail.
 */
export function buildExpenseNotificationIdempotencyKey(params: {
  event: "submitted" | "decided";
  expenseId: string;
  at: string | null;
  recipientAccountId: string;
  decision?: ExpenseDecision;
}): string {
  const base = `fynrafinance:expense:${params.event}:${params.expenseId}:${params.at ?? "-"}:${params.recipientAccountId}`;
  return params.decision ? `${base}:${params.decision}` : base;
}

function describeExpense(expense: ExpenseNotificationExpense): string {
  const merchant = expense.merchantName?.trim() || "bez nazwy kontrahenta";
  const date = formatDocumentDate(expense.documentDate);
  const amount = formatMoney(expense.grossAmount, expense.currency);
  return date ? `${merchant}, ${amount}, dokument z ${date}` : `${merchant}, ${amount}`;
}

/** Treść e-maila do osoby akceptującej o nowym wydatku. */
export function buildExpenseSubmittedMessage(input: {
  authorName: string;
  expense: ExpenseNotificationExpense;
}): ExpenseNotificationMessage {
  const name = input.authorName.trim() || "Pracownik";
  return {
    title: `Wydatek do akceptacji: ${name}`,
    body: `${name} składa wydatek: ${describeExpense(input.expense)}.`,
  };
}

/** Treść e-maila do autora o akceptacji albo odrzuceniu wydatku (z powodem odrzucenia). */
export function buildExpenseDecidedMessage(input: {
  expense: ExpenseNotificationExpense;
  decision: ExpenseDecision;
  deciderName?: string | null;
}): ExpenseNotificationMessage {
  const parts = [`${describeExpense(input.expense)}.`];
  const decider = input.deciderName?.trim() ?? "";
  if (decider) parts.push(`Decyzja: ${decider}.`);
  const reason = input.expense.rejectionReason?.trim() ?? "";
  if (input.decision === "REJECTED" && reason) parts.push(`Powód: „${reason}”.`);
  return {
    title: input.decision === "APPROVED" ? "Wydatek zaakceptowany" : "Wydatek odrzucony",
    body: parts.join(" "),
  };
}

function describeNotificationError(error: unknown): string {
  if (error instanceof CoreApiError) {
    return `CoreApiError (HTTP ${error.status}, ${error.code}, requestId=${error.requestId})`;
  }
  if (error instanceof CoreMachineTokenError) {
    const parts = [error.status !== undefined ? `HTTP ${error.status}` : null, error.code ?? null].filter(Boolean);
    return parts.length > 0 ? `CoreMachineTokenError (${parts.join(", ")})` : "CoreMachineTokenError";
  }
  return error instanceof Error ? error.name : "UnknownError";
}

/**
 * Konta osób, które mogą zaakceptować wydatek: aktywni kierownicy jednostki wydatku i jednostek nad nią,
 * z FynraFinance i uprawnieniem `expenses.approve` obejmującym tę jednostkę, bez autora wydatku.
 * Błąd pobrania uprawnień jednej osoby nie przerywa sprawdzania pozostałych.
 */
export async function resolveExpenseApproverAccountIds(
  params: {
    organizationId: string;
    expense: Pick<ExpenseNotificationExpense, "accountId" | "unitId">;
    units: readonly { readonly id: string; readonly parentId: string | null }[];
    directory: OrganizationDirectory;
  },
  options: Pick<ExpenseNotificationOptions, "warn" | "getPermissionSnapshot"> = {},
): Promise<string[]> {
  const unitId = params.expense.unitId;
  if (!unitId) return [];
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const getSnapshot = options.getPermissionSnapshot ?? getPermissionSnapshotForAccount;

  const parentOf = new Map(params.units.map((unit) => [unit.id, unit.parentId]));
  const candidateEmployeeIds = new Set<string>();
  const visited = new Set<string>();
  for (
    let current: string | null | undefined = unitId;
    current && !visited.has(current);
    current = parentOf.get(current)
  ) {
    visited.add(current);
    for (const leaderId of params.directory.leadersByUnit.get(current) ?? []) candidateEmployeeIds.add(leaderId);
  }

  const author = params.expense.accountId.toLowerCase();
  const resolved = await Promise.all(
    [...candidateEmployeeIds].map(async (employeeId): Promise<string | null> => {
      const person = params.directory.people.get(employeeId);
      if (!person || person.status !== "ACTIVE" || !person.accountId) return null;
      if (person.accountId.toLowerCase() === author) return null;
      try {
        const snapshot = await getSnapshot({ organizationId: params.organizationId, accountId: person.accountId });
        if (!snapshot.products.includes(FYNRAFINANCE_PERMISSIONS.product)) return null;
        const scope = scopeOf(snapshot, FYNRAFINANCE_PERMISSIONS.keys["expenses.approve"]);
        return scopeCoversUnit(scope, unitId) ? person.accountId : null;
      } catch (error) {
        warn(
          `[fynrafinance.notifications] Nie udało się sprawdzić uprawnień adresata e-maila (${describeNotificationError(error)}).`,
        );
        return null;
      }
    }),
  );
  return [...new Set(resolved.filter((accountId): accountId is string => accountId !== null))];
}

async function deliver(
  params: {
    organizationId: string;
    recipientAccountId: string;
    expenseId: string;
    idempotencyKey: string;
    message: ExpenseNotificationMessage;
    hash: "#wydatki" | "#moje-wydatki";
  },
  options: Pick<ExpenseNotificationOptions, "core" | "appUrl" | "timeoutMs" | "warn">,
): Promise<void> {
  const core = options.core ?? getMachineCoreClient();
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const actionUrl = buildExpenseActionUrl(options.appUrl ?? config.appUrl, params.hash);
  try {
    await core.sendNotification({
      path: { organizationId: params.organizationId },
      body: {
        recipientAccountId: params.recipientAccountId,
        category: FYNRAFINANCE_EXPENSES_NOTIFICATION_CATEGORY,
        title: params.message.title,
        body: params.message.body,
        ...(actionUrl ? { actionUrl } : {}),
      },
      headers: { "Idempotency-Key": params.idempotencyKey },
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_NOTIFICATION_TIMEOUT_MS),
    });
  } catch (error) {
    warn(
      `[fynrafinance.notifications] Nie udało się wysłać e-maila (wydatek ${params.expenseId}, ${describeNotificationError(error)}).`,
    );
  }
}

/**
 * E-mail do osób akceptujących po złożeniu wydatku. Działa po zapisaniu zmiany i nigdy nie rzuca wyjątku:
 * awaria Core albo katalogu nie cofa złożenia.
 */
export async function notifyExpenseSubmitted(
  params: {
    organizationId: string;
    expense: ExpenseNotificationExpense;
    units: readonly { readonly id: string; readonly parentId: string | null }[];
    directory: OrganizationDirectory | null;
  },
  options: ExpenseNotificationOptions = {},
): Promise<void> {
  if (!params.directory) return;
  const directory = params.directory;
  const recipients = await resolveExpenseApproverAccountIds({ ...params, directory }, options);
  if (recipients.length === 0) return;

  const authorName = directory.peopleByAccount.get(params.expense.accountId.toLowerCase())?.fullName ?? "";
  const message = buildExpenseSubmittedMessage({ authorName, expense: params.expense });
  await Promise.all(
    recipients.map((recipientAccountId) =>
      deliver(
        {
          organizationId: params.organizationId,
          recipientAccountId,
          expenseId: params.expense.id,
          idempotencyKey: buildExpenseNotificationIdempotencyKey({
            event: "submitted",
            expenseId: params.expense.id,
            at: params.expense.submittedAt,
            recipientAccountId,
          }),
          message,
          hash: "#wydatki",
        },
        options,
      ),
    ),
  );
}

/** E-mail do autora po akceptacji albo odrzuceniu wydatku. Nigdy nie rzuca wyjątku. */
export async function notifyExpenseDecided(
  params: {
    organizationId: string;
    expense: ExpenseNotificationExpense;
    decision: ExpenseDecision;
    deciderAccountId: string;
    directory: OrganizationDirectory | null;
  },
  options: ExpenseNotificationOptions = {},
): Promise<void> {
  if (params.expense.accountId.toLowerCase() === params.deciderAccountId.toLowerCase()) return;
  // Po usunięciu danych osoby autor nie ma już konta w katalogu Core; e-maila do niego nie wysyłamy.
  if (params.directory && !params.directory.peopleByAccount.has(params.expense.accountId.toLowerCase())) return;
  const deciderName = params.directory?.peopleByAccount.get(params.deciderAccountId.toLowerCase())?.fullName ?? null;
  const message = buildExpenseDecidedMessage({ expense: params.expense, decision: params.decision, deciderName });
  await deliver(
    {
      organizationId: params.organizationId,
      recipientAccountId: params.expense.accountId,
      expenseId: params.expense.id,
      idempotencyKey: buildExpenseNotificationIdempotencyKey({
        event: "decided",
        expenseId: params.expense.id,
        at: params.expense.decidedAt,
        recipientAccountId: params.expense.accountId,
        decision: params.decision,
      }),
      message,
      hash: "#moje-wydatki",
    },
    options,
  );
}
