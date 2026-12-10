import "server-only";
import { BUDGET_ALERT_THRESHOLDS, FYNRAFINANCE_PERMISSIONS, type BudgetPeriod } from "@fynrafinance/contracts";
import { uuidv7, withUser } from "@fynrafinance/db";
import { scopeOf, type PermissionSnapshot } from "@monorise-team/permissions";
import { CoreApiError, type CoreClient } from "@monorise-team/sdk";
import type { Caller } from "./auth";
import { periodLabel, thresholdReached, usedPercent } from "./budget-periods";
import { computeBudgetUsage, type UnitTree } from "./budget-usage";
import { config } from "./config";
import { getMachineCoreClient } from "./core";
import { tryGetOrganizationDirectory, tryGetOrganizationUnitNames, type OrganizationDirectory } from "./core-directory";
import { CoreMachineTokenError } from "./core-machine";
import { getDb } from "./db";
import { formatDateOnly } from "./expense-math";
import { scopeCoversUnit } from "./expenses-access";
import { DEFAULT_NOTIFICATION_TIMEOUT_MS, formatMoney } from "./expense-notifications";
import { getPermissionSnapshotForAccount } from "./permissions";

/** Kategoria e-maili MonoriseCore dla ostrzeżeń o budżetach FynraFinance (ADR-0048, ADR-0111). */
export const FYNRAFINANCE_BUDGETS_NOTIFICATION_CATEGORY = "fynrafinance.budgets" as const;

export interface BudgetAlertMessageInput {
  readonly threshold: number;
  readonly spentAmount: number;
  readonly budgetAmount: number;
  readonly unitName: string | null;
  readonly categoryName: string | null;
  readonly period: BudgetPeriod;
  readonly periodStart: string;
}

/** Treść ostrzeżenia w skrzynce i e-mailu, np. „Budżet wykorzystany w 80%: Oddział Kraków”. */
export function buildBudgetAlertMessage(input: BudgetAlertMessageInput): { title: string; body: string } {
  const base = input.threshold >= 100 ? "Budżet wykorzystany w całości" : `Budżet wykorzystany w ${input.threshold}%`;
  const scope = input.categoryName ?? "Wszystkie wydatki";
  const percent = usedPercent(input.spentAmount, input.budgetAmount);
  return {
    title: input.unitName ? `${base}: ${input.unitName}` : base,
    body:
      `${scope}, ${periodLabel(input.period, input.periodStart)}: ` +
      `${formatMoney(input.spentAmount, "PLN")} z ${formatMoney(input.budgetAmount, "PLN")} (${percent}%).`,
  };
}

function budgetsActionUrl(appUrl: string): string | null {
  try {
    const parsed = new URL(appUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.origin}/#budzety`;
  } catch {
    return null;
  }
}

function describeError(error: unknown): string {
  if (error instanceof CoreApiError) return `CoreApiError (HTTP ${error.status}, ${error.code})`;
  if (error instanceof CoreMachineTokenError) return "CoreMachineTokenError";
  return error instanceof Error ? error.name : "UnknownError";
}

export interface BudgetAlertOptions {
  core?: Pick<CoreClient, "sendNotification">;
  appUrl?: string;
  warn?: (message: string) => void;
  getPermissionSnapshot?: (target: { organizationId: string; accountId: string }) => Promise<PermissionSnapshot>;
}

function canReadBudgetUnit(snapshot: PermissionSnapshot, unitId: string): boolean {
  if (!snapshot.products.includes(FYNRAFINANCE_PERMISSIONS.product)) return false;
  const keys = FYNRAFINANCE_PERMISSIONS.keys;
  return (
    scopeCoversUnit(scopeOf(snapshot, keys["budgets.read"]), unitId) ||
    scopeCoversUnit(scopeOf(snapshot, keys["budgets.manage"]), unitId)
  );
}

/**
 * Adresaci ostrzeżenia: aktywni kierownicy jednostki budżetu z dostępem do budżetu tej jednostki
 * (gdy ich nie ma, kierownicy najbliższej jednostki wyżej) oraz osoba, która ustawiła budżet.
 */
export async function resolveBudgetAlertRecipients(
  params: {
    organizationId: string;
    budget: { readonly unitId: string; readonly createdByAccountId: string };
    units: UnitTree;
    directory: OrganizationDirectory;
  },
  options: Pick<BudgetAlertOptions, "warn" | "getPermissionSnapshot"> = {},
): Promise<string[]> {
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const getSnapshot = options.getPermissionSnapshot ?? getPermissionSnapshotForAccount;
  const check = async (accountId: string): Promise<boolean> => {
    try {
      const snapshot = await getSnapshot({ organizationId: params.organizationId, accountId });
      return canReadBudgetUnit(snapshot, params.budget.unitId);
    } catch (error) {
      warn(`[fynrafinance.budgets] Nie udało się sprawdzić uprawnień adresata ostrzeżenia (${describeError(error)}).`);
      return false;
    }
  };

  const recipients = new Set<string>();
  const parentOf = new Map(params.units.map((unit) => [unit.id, unit.parentId]));
  const visited = new Set<string>();
  for (
    let current: string | null | undefined = params.budget.unitId;
    current && !visited.has(current) && recipients.size === 0;
    current = parentOf.get(current)
  ) {
    visited.add(current);
    const accounts = (params.directory.leadersByUnit.get(current) ?? [])
      .map((employeeId) => params.directory.people.get(employeeId))
      .filter((person) => person?.status === "ACTIVE" && person.accountId)
      .map((person) => person!.accountId!);
    const allowed = await Promise.all(accounts.map(async (accountId) => ((await check(accountId)) ? accountId : null)));
    for (const accountId of allowed) if (accountId) recipients.add(accountId);
  }

  const author = params.budget.createdByAccountId;
  if (![...recipients].some((id) => id.toLowerCase() === author.toLowerCase()) && (await check(author))) {
    recipients.add(author);
  }
  return [...recipients];
}

interface NewAlert {
  readonly id: string;
  readonly threshold: number;
  readonly spentAmount: number;
  readonly budget: {
    readonly id: string;
    readonly unitId: string;
    readonly categoryName: string | null;
    readonly period: BudgetPeriod;
    readonly periodStart: string;
    readonly amount: number;
    readonly createdByAccountId: string;
  };
}

/**
 * Sprawdza progi 80% i 100% wskazanych budżetów po zmianie wykonania albo kwoty budżetu.
 * Nowe ostrzeżenie trafia do skrzynki adresatów i e-mailem przez Core (najwyższy nowy próg budżetu);
 * próg, którego wykonanie już nie osiąga (np. po podniesieniu kwoty), wraca do gotowości.
 * Działa po zapisaniu zmiany i nigdy nie rzuca wyjątku.
 */
export async function evaluateBudgetAlerts(
  caller: Caller,
  units: UnitTree,
  budgetIds: readonly string[],
  options: BudgetAlertOptions = {},
): Promise<void> {
  if (budgetIds.length === 0) return;
  const warn = options.warn ?? ((message: string) => console.warn(message));
  try {
    const created = await withUser(getDb(), caller, async (tx) => {
      const budgets = await tx.budget.findMany({
        where: { id: { in: [...budgetIds] } },
        include: { category: { select: { name: true } } },
      });
      const specs = budgets.map((budget) => ({
        id: budget.id,
        unitId: budget.unitId,
        categoryId: budget.categoryId,
        period: budget.period,
        periodStart: formatDateOnly(budget.periodStart)!,
      }));
      const usage = await computeBudgetUsage(tx, specs, units);
      const active = await tx.budgetAlert.findMany({
        where: { budgetId: { in: budgets.map((budget) => budget.id) }, clearedAt: null },
        select: { id: true, budgetId: true, threshold: true },
      });

      const newAlerts: NewAlert[] = [];
      for (const budget of budgets) {
        const spec = specs.find((entry) => entry.id === budget.id)!;
        const spentAmount = usage.get(budget.id)?.spentAmount ?? 0;
        const amount = Number(budget.amount);
        for (const threshold of BUDGET_ALERT_THRESHOLDS) {
          const reached = thresholdReached(spentAmount, amount, threshold);
          const existing = active.find((alert) => alert.budgetId === budget.id && alert.threshold === threshold);
          if (reached && !existing) {
            const id = uuidv7();
            const inserted = await tx.budgetAlert.createMany({
              data: [
                {
                  id,
                  organizationId: caller.organizationId,
                  budgetId: budget.id,
                  threshold,
                  spentAmount: BigInt(spentAmount),
                  budgetAmount: budget.amount,
                },
              ],
              skipDuplicates: true,
            });
            if (inserted.count === 1) {
              newAlerts.push({
                id,
                threshold,
                spentAmount,
                budget: {
                  id: budget.id,
                  unitId: budget.unitId,
                  categoryName: budget.category?.name ?? null,
                  period: budget.period,
                  periodStart: spec.periodStart,
                  amount,
                  createdByAccountId: budget.createdByAccountId,
                },
              });
            }
          } else if (!reached && existing) {
            await tx.budgetAlert.updateMany({
              where: { id: existing.id, clearedAt: null },
              data: { clearedAt: new Date() },
            });
          }
        }
      }
      return newAlerts;
    });
    if (created.length === 0) return;

    // Jedno powiadomienie na budżet: najwyższy nowy próg (np. budżet od razu przekroczony daje tylko 100%)
    const highest = new Map<string, NewAlert>();
    for (const alert of created) {
      const current = highest.get(alert.budget.id);
      if (!current || alert.threshold > current.threshold) highest.set(alert.budget.id, alert);
    }
    const [directory, unitNames] = await Promise.all([
      tryGetOrganizationDirectory(caller.organizationId),
      tryGetOrganizationUnitNames(caller),
    ]);
    if (!directory) return;
    for (const alert of highest.values()) {
      await deliverBudgetAlert(caller, alert, { units, directory, unitNames }, options);
    }
  } catch (error) {
    warn(`[fynrafinance.budgets] Nie udało się sprawdzić progów budżetów (${describeError(error)}).`);
  }
}

async function deliverBudgetAlert(
  caller: Caller,
  alert: NewAlert,
  context: { units: UnitTree; directory: OrganizationDirectory; unitNames: ReadonlyMap<string, string> },
  options: BudgetAlertOptions,
): Promise<void> {
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const recipients = await resolveBudgetAlertRecipients(
    {
      organizationId: caller.organizationId,
      budget: alert.budget,
      units: context.units,
      directory: context.directory,
    },
    options,
  );
  if (recipients.length === 0) return;

  // Wpisy dla innych osób bez RETURNING: polityka RLS pozwala czytać tylko własną skrzynkę
  await withUser(getDb(), caller, (tx) =>
    tx.inboxItem.createMany({
      data: recipients.map((recipientAccountId) => ({
        id: uuidv7(),
        organizationId: caller.organizationId,
        recipientAccountId,
        kind: "BUDGET_THRESHOLD" as const,
        budgetAlertId: alert.id,
      })),
      skipDuplicates: true,
    }),
  );

  const message = buildBudgetAlertMessage({
    threshold: alert.threshold,
    spentAmount: alert.spentAmount,
    budgetAmount: alert.budget.amount,
    unitName: context.unitNames.get(alert.budget.unitId) ?? null,
    categoryName: alert.budget.categoryName,
    period: alert.budget.period,
    periodStart: alert.budget.periodStart,
  });
  const core = options.core ?? getMachineCoreClient();
  const actionUrl = budgetsActionUrl(options.appUrl ?? config.appUrl);
  await Promise.all(
    recipients.map(async (recipientAccountId) => {
      try {
        await core.sendNotification({
          path: { organizationId: caller.organizationId },
          body: {
            recipientAccountId,
            category: FYNRAFINANCE_BUDGETS_NOTIFICATION_CATEGORY,
            title: message.title,
            body: message.body,
            ...(actionUrl ? { actionUrl } : {}),
          },
          headers: { "Idempotency-Key": `fynrafinance:budget-alert:${alert.id}:${recipientAccountId}` },
          signal: AbortSignal.timeout(DEFAULT_NOTIFICATION_TIMEOUT_MS),
        });
      } catch (error) {
        warn(`[fynrafinance.budgets] Nie udało się wysłać e-maila (ostrzeżenie ${alert.id}, ${describeError(error)}).`);
      }
    }),
  );
}
