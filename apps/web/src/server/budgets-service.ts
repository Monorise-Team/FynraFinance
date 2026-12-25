import "server-only";
import {
  BudgetListQuery,
  CreateBudgetInput,
  FYNRAFINANCE_PERMISSIONS,
  MAX_BUDGET_EXPENSES,
  MONORISE_AUTHOR_NAME,
  UpdateBudgetInput,
  type Budget,
  type BudgetDetail,
  type BudgetExpense,
  type Currency,
  type ExpenseBudgetImpact,
  type ExpenseStatus,
} from "@fynrafinance/contracts";
import { Prisma, uuidv7, withUser, type Tx } from "@fynrafinance/db";
import { scopeOf, type PermissionSnapshot } from "@monorise-team/permissions";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { evaluateBudgetAlerts } from "./budget-alerts";
import {
  periodLabel,
  periodLastDay,
  periodStartError,
  periodStartsContaining,
  periodStartsOfYear,
  usedPercent,
  periodEndExclusive,
} from "./budget-periods";
import { computeBudgetUsage, EMPTY_USAGE, type BudgetUsage, type UnitTree } from "./budget-usage";
import {
  expandUnitSubtree,
  tryGetOrganizationDirectory,
  tryGetOrganizationUnitNames,
  type OrganizationDirectory,
} from "./core-directory";
import { getDb } from "./db";
import { formatDateOnly, normalizeOptionalText, parseDateOnly } from "./expense-math";
import { canSeeExpense, EXPENSE_NOT_FOUND_MESSAGE, scopeCoversUnit, type ExpenseUnitScope } from "./expenses-access";
import { prismaExpensesStore } from "./expenses-store-prisma";
import { assertProductAccess, getPermissionSnapshot } from "./permissions";

const KEYS = FYNRAFINANCE_PERMISSIONS.keys;
const BUDGET_NOT_FOUND_MESSAGE = "Nie znaleziono budżetu";
const COUNTED_STATUSES: readonly ExpenseStatus[] = ["APPROVED", "SETTLED"];
const BUDGET_EXPENSE_STATUSES: ExpenseStatus[] = ["SUBMITTED", "APPROVED", "SETTLED"];

// ── Zakresy ──────────────────────────────────────────────────────────────────

/** Jednostki, w których osoba widzi budżety: suma zakresów `budgets.read` i `budgets.manage`. */
export function readableBudgetScope(snapshot: PermissionSnapshot): ExpenseUnitScope {
  const unitIds = new Set<string>();
  for (const scope of [scopeOf(snapshot, KEYS["budgets.read"]), scopeOf(snapshot, KEYS["budgets.manage"])]) {
    if (scope.type === "ORGANIZATION") return { type: "ORGANIZATION" };
    if (scope.type === "LIMITED") for (const unitId of scope.unitIds) unitIds.add(unitId);
  }
  return unitIds.size > 0 ? { type: "LIMITED", unitIds: [...unitIds] } : { type: "NONE" };
}

function canManageBudgetUnit(snapshot: PermissionSnapshot, unitId: string): boolean {
  return scopeCoversUnit(scopeOf(snapshot, KEYS["budgets.manage"]), unitId);
}

function assertCanManageUnit(snapshot: PermissionSnapshot, unitId: string): void {
  if (!canManageBudgetUnit(snapshot, unitId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do ustawiania budżetów w tej jednostce");
  }
}

function validationError(field: string, message: string): ApiFailure {
  return new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [{ field, message }]);
}

/** Jednostka i jednostki nad nią (budżet jednostki wyżej obejmuje także jej zespoły). */
function unitWithAncestors(unitId: string, units: UnitTree): string[] {
  const parentOf = new Map(units.map((unit) => [unit.id, unit.parentId]));
  const result: string[] = [];
  for (let current: string | null | undefined = unitId; current && !result.includes(current);) {
    result.push(current);
    current = parentOf.get(current);
  }
  return result;
}

// ── Widok budżetu ────────────────────────────────────────────────────────────

const BUDGET_INCLUDE = { category: { select: { name: true } } } satisfies Prisma.BudgetInclude;
type BudgetRow = Prisma.BudgetGetPayload<{ include: typeof BUDGET_INCLUDE }>;

interface ViewContext {
  readonly caller: Caller;
  readonly snapshot: PermissionSnapshot;
  readonly directory: OrganizationDirectory | null;
  readonly unitNames: ReadonlyMap<string, string>;
}

async function loadViewContext(caller: Caller, snapshot: PermissionSnapshot): Promise<ViewContext> {
  const [directory, unitNames] = await Promise.all([
    tryGetOrganizationDirectory(caller.organizationId),
    tryGetOrganizationUnitNames(caller),
  ]);
  return { caller, snapshot, directory, unitNames };
}

function accountName(accountId: string | null, context: ViewContext): string | null {
  if (accountId === null) return MONORISE_AUTHOR_NAME;
  const fromDirectory = context.directory?.peopleByAccount.get(accountId.toLowerCase())?.fullName;
  if (fromDirectory) return fromDirectory;
  if (accountId === context.caller.accountId) return context.caller.session?.profile.name?.trim() || null;
  return null;
}

function specOf(row: BudgetRow) {
  return {
    id: row.id,
    unitId: row.unitId,
    categoryId: row.categoryId,
    period: row.period,
    periodStart: formatDateOnly(row.periodStart)!,
  };
}

function toBudgetDto(row: BudgetRow, usage: BudgetUsage, context: ViewContext): Budget {
  const periodStart = formatDateOnly(row.periodStart)!;
  const amount = Number(row.amount);
  const canManage = canManageBudgetUnit(context.snapshot, row.unitId);
  return {
    id: row.id,
    unitId: row.unitId,
    unitName: context.unitNames.get(row.unitId) ?? null,
    categoryId: row.categoryId,
    categoryName: row.category?.name ?? null,
    period: row.period,
    periodStart,
    periodEnd: periodLastDay(row.period, periodStart),
    periodLabel: periodLabel(row.period, periodStart),
    amount,
    note: row.note,
    spentAmount: usage.spentAmount,
    pendingAmount: usage.pendingAmount,
    missingRateCount: usage.missingRateCount,
    usedPercent: usedPercent(usage.spentAmount, amount),
    createdByAccountId: row.createdByAccountId,
    createdByName: accountName(row.createdByAccountId, context),
    updatedByAccountId: row.updatedByAccountId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canEdit: canManage,
    canDelete: canManage,
  };
}

async function toBudgetDtos(tx: Tx, rows: readonly BudgetRow[], context: ViewContext): Promise<Budget[]> {
  const usage = await computeBudgetUsage(tx, rows.map(specOf), context.snapshot.units);
  return rows.map((row) => toBudgetDto(row, usage.get(row.id) ?? EMPTY_USAGE, context));
}

async function resolveVisibleBudget(caller: Caller, budgetId: string) {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const readable = readableBudgetScope(snapshot);
  if (readable.type === "NONE") throw new ApiFailure(404, "NOT_FOUND", BUDGET_NOT_FOUND_MESSAGE);
  const row = await withUser(getDb(), caller, (tx) =>
    tx.budget.findUnique({ where: { id: budgetId }, include: BUDGET_INCLUDE }),
  );
  if (!row || !scopeCoversUnit(readable, row.unitId)) {
    throw new ApiFailure(404, "NOT_FOUND", BUDGET_NOT_FOUND_MESSAGE);
  }
  return { snapshot, row };
}

// ── Lista, karta, ustawianie i usuwanie ──────────────────────────────────────

export async function listBudgets(caller: Caller, searchParams: URLSearchParams): Promise<Budget[]> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const readable = readableBudgetScope(snapshot);
  if (readable.type === "NONE") {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do przeglądania budżetów");
  }
  const query = BudgetListQuery.parse(Object.fromEntries(searchParams.entries()));

  const and: Prisma.BudgetWhereInput[] = [
    {
      periodStart: {
        gte: parseDateOnly(`${query.year}-01-01`),
        lt: parseDateOnly(`${query.year + 1}-01-01`),
      },
    },
  ];
  if (readable.type === "LIMITED") and.push({ unitId: { in: [...readable.unitIds] } });
  if (query.unitId) and.push({ unitId: { in: expandUnitSubtree(query.unitId, snapshot.units) } });
  if (query.period) and.push({ period: query.period });

  const context = await loadViewContext(caller, snapshot);
  return withUser(getDb(), caller, async (tx) => {
    const rows = await tx.budget.findMany({
      where: { AND: and },
      include: BUDGET_INCLUDE,
      orderBy: [{ periodStart: "asc" }, { period: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
    return toBudgetDtos(tx, rows, context);
  });
}

export async function getBudget(caller: Caller, budgetId: string): Promise<BudgetDetail> {
  const { snapshot, row } = await resolveVisibleBudget(caller, budgetId);
  const context = await loadViewContext(caller, snapshot);
  const spec = specOf(row);

  return withUser(getDb(), caller, async (tx) => {
    const [budget] = await toBudgetDtos(tx, [row], context);
    const expenses = await tx.expense.findMany({
      where: {
        status: { in: BUDGET_EXPENSE_STATUSES },
        unitId: { in: expandUnitSubtree(spec.unitId, snapshot.units) },
        ...(spec.categoryId ? { categoryId: spec.categoryId } : {}),
        documentDate: {
          gte: parseDateOnly(spec.periodStart),
          lt: parseDateOnly(periodEndExclusive(spec.period, spec.periodStart)),
        },
      },
      include: { category: { select: { name: true } }, lines: { select: { netAmount: true, netAmountPln: true } } },
      orderBy: [{ documentDate: "desc" }, { id: "desc" }],
      take: MAX_BUDGET_EXPENSES + 1,
    });
    const items: BudgetExpense[] = expenses.slice(0, MAX_BUDGET_EXPENSES).map((expense) => {
      const missingPln = expense.lines.some((line) => line.netAmountPln === null);
      return {
        id: expense.id,
        accountId: expense.accountId,
        authorName: accountName(expense.accountId, context),
        unitId: expense.unitId!,
        unitName: context.unitNames.get(expense.unitId!) ?? null,
        categoryId: expense.categoryId,
        categoryName: expense.category?.name ?? null,
        merchantName: expense.merchantName,
        documentDate: formatDateOnly(expense.documentDate)!,
        status: expense.status as ExpenseStatus,
        currency: expense.currency as Currency,
        netAmount: expense.lines.reduce((sum, line) => sum + Number(line.netAmount), 0),
        netAmountPln: missingPln ? null : expense.lines.reduce((sum, line) => sum + Number(line.netAmountPln), 0),
        counted: COUNTED_STATUSES.includes(expense.status as ExpenseStatus),
      };
    });
    return { ...budget!, expenses: items, expensesTruncated: expenses.length > MAX_BUDGET_EXPENSES };
  });
}

export async function createBudgets(caller: Caller, raw: unknown): Promise<Budget[]> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  if (scopeOf(snapshot, KEYS["budgets.manage"]).type === "NONE") {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do ustawiania budżetów");
  }
  const input = CreateBudgetInput.parse(raw);
  if (!snapshot.units.some((unit) => unit.id === input.unitId)) {
    throw validationError("unitId", "Nieznana jednostka firmy");
  }
  assertCanManageUnit(snapshot, input.unitId);
  const startError = periodStartError(input.period, input.periodStart);
  if (startError) throw validationError("periodStart", startError);
  if (input.wholeYear && input.period === "YEAR") {
    throw validationError("wholeYear", "Cały rok można ustawić tylko dla budżetów miesięcznych albo kwartalnych");
  }
  const starts = input.wholeYear ? periodStartsOfYear(input.period, input.periodStart) : [input.periodStart];
  const categoryId = input.categoryId ?? null;
  const note = normalizeOptionalText(input.note);

  const context = await loadViewContext(caller, snapshot);
  const budgets = await withUser(getDb(), caller, async (tx) => {
    if (categoryId) {
      const category = await tx.expenseCategory.findFirst({ where: { id: categoryId, active: true } });
      if (!category) throw validationError("categoryId", "Wybrana kategoria nie istnieje lub jest nieaktywna");
    }
    const ids = starts.map(() => uuidv7());
    try {
      await tx.budget.createMany({
        data: starts.map((periodStart, index) => ({
          id: ids[index]!,
          organizationId: caller.organizationId,
          unitId: input.unitId,
          categoryId,
          period: input.period,
          periodStart: parseDateOnly(periodStart),
          amount: BigInt(input.amount),
          note,
          createdByAccountId: caller.accountId,
          updatedByAccountId: caller.accountId,
        })),
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ApiFailure(
          409,
          "CONFLICT",
          starts.length > 1
            ? "Jednostka ma już budżet na co najmniej jeden z tych okresów w tej kategorii"
            : "Jednostka ma już budżet na ten okres w tej kategorii",
        );
      }
      throw error;
    }
    const rows = await tx.budget.findMany({
      where: { id: { in: ids } },
      include: BUDGET_INCLUDE,
      orderBy: { periodStart: "asc" },
    });
    return toBudgetDtos(tx, rows, context);
  });

  await evaluateBudgetAlerts(
    caller,
    snapshot.units,
    budgets.map((budget) => budget.id),
  );
  return budgets;
}

export async function updateBudget(caller: Caller, budgetId: string, raw: unknown): Promise<Budget> {
  const { snapshot, row } = await resolveVisibleBudget(caller, budgetId);
  assertCanManageUnit(snapshot, row.unitId);
  const input = UpdateBudgetInput.parse(raw);

  const updated = await withUser(getDb(), caller, async (tx) => {
    const result = await tx.budget.updateMany({
      where: { id: budgetId },
      data: {
        ...(input.amount !== undefined ? { amount: BigInt(input.amount) } : {}),
        ...(input.note !== undefined ? { note: normalizeOptionalText(input.note) } : {}),
        updatedByAccountId: caller.accountId,
      },
    });
    if (result.count === 0) return null;
    return tx.budget.findUniqueOrThrow({ where: { id: budgetId }, include: BUDGET_INCLUDE });
  });
  if (!updated) throw new ApiFailure(404, "NOT_FOUND", BUDGET_NOT_FOUND_MESSAGE);

  if (input.amount !== undefined) await evaluateBudgetAlerts(caller, snapshot.units, [budgetId]);
  const context = await loadViewContext(caller, snapshot);
  return withUser(getDb(), caller, async (tx) => (await toBudgetDtos(tx, [updated], context))[0]!);
}

export async function deleteBudget(caller: Caller, budgetId: string): Promise<void> {
  const { snapshot, row } = await resolveVisibleBudget(caller, budgetId);
  assertCanManageUnit(snapshot, row.unitId);
  const deleted = await withUser(getDb(), caller, (tx) => tx.budget.deleteMany({ where: { id: budgetId } }));
  if (deleted.count === 0) throw new ApiFailure(404, "NOT_FOUND", BUDGET_NOT_FOUND_MESSAGE);
}

// ── Budżety a wydatek ────────────────────────────────────────────────────────

interface ExpenseForBudgets {
  readonly unitId: string | null;
  readonly categoryId: string | null;
  readonly documentDate: string | null;
}

/** Budżety, do których liczy się wydatek: jednostka i jednostki wyżej, ta sama kategoria albo bez kategorii. */
async function findBudgetsForExpense(tx: Tx, expense: ExpenseForBudgets, units: UnitTree): Promise<BudgetRow[]> {
  if (!expense.unitId || !expense.documentDate) return [];
  const starts = periodStartsContaining(expense.documentDate);
  return tx.budget.findMany({
    where: {
      unitId: { in: unitWithAncestors(expense.unitId, units) },
      AND: [
        { OR: [{ categoryId: null }, ...(expense.categoryId ? [{ categoryId: expense.categoryId }] : [])] },
        {
          OR: (["MONTH", "QUARTER", "YEAR"] as const).map((period) => ({
            period,
            periodStart: parseDateOnly(starts[period]),
          })),
        },
      ],
    },
    include: BUDGET_INCLUDE,
    orderBy: [{ period: "asc" }, { periodStart: "asc" }],
  });
}

/**
 * Sprawdza progi budżetów, do których liczy się wydatek (po akceptacji albo zmianie kursu
 * zaakceptowanego wydatku). Nigdy nie rzuca wyjątku.
 */
export async function evaluateBudgetsForExpense(
  caller: Caller,
  snapshot: PermissionSnapshot,
  expense: ExpenseForBudgets,
): Promise<void> {
  try {
    const budgets = await withUser(getDb(), caller, (tx) => findBudgetsForExpense(tx, expense, snapshot.units));
    await evaluateBudgetAlerts(
      caller,
      snapshot.units,
      budgets.map((budget) => budget.id),
    );
  } catch (error) {
    console.warn(
      `[fynrafinance.budgets] Nie udało się znaleźć budżetów wydatku (${error instanceof Error ? error.name : "UnknownError"}).`,
    );
  }
}

/** Wpływ wydatku na budżety widoczne dla osoby, np. „po akceptacji 9 840 zł z 12 000 zł (82%)”. */
export async function getExpenseBudgetImpact(caller: Caller, expenseId: string): Promise<ExpenseBudgetImpact[]> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const expense = await prismaExpensesStore.findExpenseById(caller, expenseId);
  if (!expense || !canSeeExpense(caller, snapshot, expense)) {
    throw new ApiFailure(404, "NOT_FOUND", EXPENSE_NOT_FOUND_MESSAGE);
  }
  if (!BUDGET_EXPENSE_STATUSES.includes(expense.status)) return [];
  const readable = readableBudgetScope(snapshot);
  if (readable.type === "NONE") return [];

  const missingPln = expense.lines.length === 0 || expense.lines.some((line) => line.netAmountPln === null);
  const expenseNet = missingPln ? null : expense.lines.reduce((sum, line) => sum + (line.netAmountPln ?? 0), 0);
  const counted = COUNTED_STATUSES.includes(expense.status);
  const context = await loadViewContext(caller, snapshot);

  return withUser(getDb(), caller, async (tx) => {
    const rows = (await findBudgetsForExpense(tx, expense, snapshot.units)).filter((row) =>
      scopeCoversUnit(readable, row.unitId),
    );
    const usage = await computeBudgetUsage(tx, rows.map(specOf), snapshot.units);
    return rows.map((row): ExpenseBudgetImpact => {
      const used = usage.get(row.id) ?? EMPTY_USAGE;
      const amount = Number(row.amount);
      const periodStart = formatDateOnly(row.periodStart)!;
      const after = counted ? used.spentAmount : expenseNet === null ? null : used.spentAmount + expenseNet;
      return {
        budgetId: row.id,
        unitId: row.unitId,
        unitName: context.unitNames.get(row.unitId) ?? null,
        categoryId: row.categoryId,
        categoryName: row.category?.name ?? null,
        period: row.period,
        periodStart,
        periodLabel: periodLabel(row.period, periodStart),
        amount,
        spentAmount: used.spentAmount,
        pendingAmount: used.pendingAmount,
        usedPercent: usedPercent(used.spentAmount, amount),
        expenseNetAmountPln: expenseNet,
        counted,
        afterApprovalAmount: after,
        afterApprovalPercent: after === null ? null : usedPercent(after, amount),
      };
    });
  });
}
