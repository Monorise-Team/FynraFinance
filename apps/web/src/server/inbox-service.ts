import "server-only";
import {
  InboxListQuery,
  UpdateInboxItemInput,
  type InboxItem,
  type InboxSummary,
  type PaginatedResult,
} from "@fynrafinance/contracts";
import { withUser, type Prisma } from "@fynrafinance/db";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { buildBudgetAlertMessage } from "./budget-alerts";
import { periodLabel } from "./budget-periods";
import { tryGetOrganizationUnitNames } from "./core-directory";
import { getDb } from "./db";
import { formatDateOnly } from "./expense-math";
import { decodeExpenseCursor, encodeExpenseCursor } from "./expenses-access";
import { assertProductAccess, getPermissionSnapshot } from "./permissions";

const INBOX_INCLUDE = {
  budgetAlert: { include: { budget: { include: { category: { select: { name: true } } } } } },
} satisfies Prisma.InboxItemInclude;
type InboxRow = Prisma.InboxItemGetPayload<{ include: typeof INBOX_INCLUDE }>;

function toInboxItemDto(row: InboxRow, unitNames: ReadonlyMap<string, string>): InboxItem {
  const alert = row.budgetAlert;
  const budget = alert?.budget;
  if (!alert || !budget) {
    return {
      id: row.id,
      kind: row.kind,
      title: "Powiadomienie",
      body: "",
      createdAt: row.createdAt.toISOString(),
      readAt: row.readAt?.toISOString() ?? null,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      budgetAlert: null,
    };
  }
  const periodStart = formatDateOnly(budget.periodStart)!;
  const unitName = unitNames.get(budget.unitId) ?? null;
  const categoryName = budget.category?.name ?? null;
  const message = buildBudgetAlertMessage({
    threshold: alert.threshold,
    spentAmount: Number(alert.spentAmount),
    budgetAmount: Number(alert.budgetAmount),
    unitName,
    categoryName,
    period: budget.period,
    periodStart,
  });
  return {
    id: row.id,
    kind: row.kind,
    title: message.title,
    body: message.body,
    createdAt: row.createdAt.toISOString(),
    readAt: row.readAt?.toISOString() ?? null,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    budgetAlert: {
      id: alert.id,
      threshold: alert.threshold,
      spentAmount: Number(alert.spentAmount),
      budgetAmount: Number(alert.budgetAmount),
      createdAt: alert.createdAt.toISOString(),
      budgetId: budget.id,
      unitId: budget.unitId,
      unitName,
      categoryId: budget.categoryId,
      categoryName,
      period: budget.period,
      periodStart,
      periodLabel: periodLabel(budget.period, periodStart),
    },
  };
}

async function assertAccess(caller: Caller): Promise<void> {
  assertProductAccess(await getPermissionSnapshot(caller));
}

/** Skrzynka zalogowanej osoby (RLS pokazuje wyłącznie jej wpisy), od najnowszych. */
export async function listInbox(caller: Caller, searchParams: URLSearchParams): Promise<PaginatedResult<InboxItem>> {
  await assertAccess(caller);
  const query = InboxListQuery.parse(Object.fromEntries(searchParams.entries()));
  const cursor = query.cursor ? decodeExpenseCursor(query.cursor) : undefined;
  const and: Prisma.InboxItemWhereInput[] = [
    { recipientAccountId: caller.accountId },
    query.status === "archived" ? { archivedAt: { not: null } } : { archivedAt: null },
  ];
  if (cursor) {
    const createdAt = new Date(cursor.createdAt);
    and.push({ OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: cursor.id } }] });
  }

  const [rows, unitNames] = await Promise.all([
    withUser(getDb(), caller, (tx) =>
      tx.inboxItem.findMany({
        where: { AND: and },
        include: INBOX_INCLUDE,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: query.limit + 1,
      }),
    ),
    tryGetOrganizationUnitNames(caller),
  ]);
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const last = page[page.length - 1];
  return {
    items: page.map((row) => toInboxItemDto(row, unitNames)),
    nextCursor: hasMore && last ? encodeExpenseCursor({ createdAt: last.createdAt.toISOString(), id: last.id }) : null,
  };
}

export async function getInboxSummary(caller: Caller): Promise<InboxSummary> {
  await assertAccess(caller);
  const unreadCount = await withUser(getDb(), caller, (tx) =>
    tx.inboxItem.count({ where: { recipientAccountId: caller.accountId, readAt: null, archivedAt: null } }),
  );
  return { unreadCount };
}

export async function updateInboxItem(caller: Caller, itemId: string, raw: unknown): Promise<InboxItem> {
  await assertAccess(caller);
  const input = UpdateInboxItemInput.parse(raw);
  const now = new Date();
  const row = await withUser(getDb(), caller, async (tx) => {
    const result = await tx.inboxItem.updateMany({
      where: { id: itemId, recipientAccountId: caller.accountId },
      data: {
        ...(input.read !== undefined ? { readAt: input.read ? now : null } : {}),
        ...(input.archived !== undefined ? { archivedAt: input.archived ? now : null } : {}),
      },
    });
    if (result.count === 0) return null;
    return tx.inboxItem.findUniqueOrThrow({ where: { id: itemId }, include: INBOX_INCLUDE });
  });
  if (!row) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono wpisu w skrzynce");
  return toInboxItemDto(row, await tryGetOrganizationUnitNames(caller));
}

export async function markAllInboxRead(caller: Caller): Promise<InboxSummary> {
  await assertAccess(caller);
  await withUser(getDb(), caller, (tx) =>
    tx.inboxItem.updateMany({
      where: { recipientAccountId: caller.accountId, readAt: null },
      data: { readAt: new Date() },
    }),
  );
  return { unreadCount: 0 };
}
