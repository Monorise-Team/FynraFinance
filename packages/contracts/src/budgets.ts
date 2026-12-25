/**
 * Kontrakty budżetów, ostrzeżeń i skrzynki FynraFinance (etap 2c, ADR-0111).
 *
 * Budżet jednostki liczy kwoty netto w złotych (grosze) z wydatków zaakceptowanych i rozliczonych,
 * według daty dokumentu, z całego poddrzewa jednostki. Wydatki czekające na akceptację są pokazywane
 * osobno (`pendingAmount`) i nie wywołują ostrzeżeń. Ostrzeżenia przy 80% i 100% trafiają do skrzynki.
 */
import { z } from "zod";
import { Currency, DateOnly, ExpenseStatus, MAX_EXPENSE_AMOUNT } from "./expenses.js";
import { PageCursor, PageLimit } from "./pagination.js";

export const BUDGET_PERIODS = ["MONTH", "QUARTER", "YEAR"] as const;
export const BudgetPeriod = z.enum(BUDGET_PERIODS);
export type BudgetPeriod = (typeof BUDGET_PERIODS)[number];

/** Progi wykorzystania budżetu (w procentach), przy których przychodzi ostrzeżenie. */
export const BUDGET_ALERT_THRESHOLDS = [80, 100] as const;
export type BudgetAlertThreshold = (typeof BUDGET_ALERT_THRESHOLDS)[number];

/** Najwięcej wydatków zwracanych w karcie budżetu (najnowsze według daty dokumentu). */
export const MAX_BUDGET_EXPENSES = 500;

export const BudgetYear = z.coerce.number().int().min(2000).max(2100);

/** Budżet z planem i wykonaniem. Kwoty w groszach, zawsze w PLN i netto. */
export const Budget = z.object({
  id: z.uuid(),
  unitId: z.uuid(),
  unitName: z.string().nullable(),
  categoryId: z.uuid().nullable(),
  categoryName: z.string().nullable(),
  period: BudgetPeriod,
  periodStart: DateOnly,
  /** Ostatni dzień okresu (włącznie). */
  periodEnd: DateOnly,
  /** Okres po polsku, np. „I kwartał 2027”, „luty 2027”, „rok 2027”. */
  periodLabel: z.string(),
  amount: z.number().int().positive(),
  note: z.string().nullable(),
  /** Wykonanie: netto w PLN wydatków zaakceptowanych i rozliczonych; ujemne, gdy przeważają korekty (ADR-0127). */
  spentAmount: z.number().int(),
  /** Netto w PLN wydatków czekających na akceptację (nie liczy się do ostrzeżeń); korekty ją zmniejszają. */
  pendingAmount: z.number().int(),
  /** Wydatki w walucie obcej bez kursu, których kwoty nie dało się jeszcze wliczyć. */
  missingRateCount: z.number().int().min(0),
  /** Wykorzystanie w procentach (zaokrąglone w dół, najmniej 0). */
  usedPercent: z.number().int().min(0),
  createdByAccountId: z.uuid(),
  createdByName: z.string().nullable(),
  updatedByAccountId: z.uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
  canEdit: z.boolean(),
  canDelete: z.boolean(),
});
export type Budget = z.infer<typeof Budget>;

export const BudgetList = z.array(Budget);
export type BudgetList = z.infer<typeof BudgetList>;

/** Wydatek wliczony do budżetu albo czekający na akceptację. */
export const BudgetExpense = z.object({
  id: z.uuid(),
  /** `null` przy fakturze za Monorise (`authorName` to wtedy „Monorise”). */
  accountId: z.uuid().nullable(),
  authorName: z.string().nullable(),
  unitId: z.uuid(),
  unitName: z.string().nullable(),
  categoryId: z.uuid().nullable(),
  categoryName: z.string().nullable(),
  merchantName: z.string().nullable(),
  documentDate: DateOnly,
  status: ExpenseStatus,
  currency: Currency,
  netAmount: z.number().int(),
  netAmountPln: z.number().int().nullable(),
  /** Czy wydatek liczy się do wykonania (zaakceptowany albo rozliczony). */
  counted: z.boolean(),
});
export type BudgetExpense = z.infer<typeof BudgetExpense>;

export const BudgetDetail = Budget.extend({
  expenses: z.array(BudgetExpense),
  /** Czy lista wydatków została ucięta do `MAX_BUDGET_EXPENSES` najnowszych. */
  expensesTruncated: z.boolean(),
});
export type BudgetDetail = z.infer<typeof BudgetDetail>;

export const BudgetListQuery = z.object({
  year: BudgetYear,
  period: BudgetPeriod.optional(),
  unitId: z.uuid().optional(),
});
export type BudgetListQuery = z.input<typeof BudgetListQuery>;

const BUDGET_AMOUNT = z
  .number()
  .int("Kwota budżetu musi być liczbą całkowitą groszy")
  .positive("Kwota budżetu musi być większa od zera")
  .max(MAX_EXPENSE_AMOUNT);
const BUDGET_NOTE = z.string().trim().max(500, "Notatka może mieć maksymalnie 500 znaków").nullable();

export const CreateBudgetInput = z.object({
  unitId: z.uuid(),
  categoryId: z.uuid().nullable().optional(),
  period: BudgetPeriod,
  /** Pierwszy dzień okresu: 1. dzień miesiąca, kwartału (styczeń, kwiecień, lipiec, październik) albo roku. */
  periodStart: DateOnly,
  amount: BUDGET_AMOUNT,
  note: BUDGET_NOTE.optional(),
  /** Od razu ta sama kwota na każdy miesiąc albo kwartał roku z `periodStart` (tylko `MONTH` i `QUARTER`). */
  wholeYear: z.boolean().optional(),
});
export type CreateBudgetInput = z.input<typeof CreateBudgetInput>;

export const UpdateBudgetInput = z
  .object({
    amount: BUDGET_AMOUNT.optional(),
    note: BUDGET_NOTE.optional(),
  })
  .refine((value) => value.amount !== undefined || value.note !== undefined, "Podaj co najmniej jedno pole do zmiany");
export type UpdateBudgetInput = z.infer<typeof UpdateBudgetInput>;

/** Wpływ wydatku na budżet, np. „9 340 zł z 12 000 zł; po akceptacji 9 840 zł (82%)”. */
export const ExpenseBudgetImpact = z.object({
  budgetId: z.uuid(),
  unitId: z.uuid(),
  unitName: z.string().nullable(),
  categoryId: z.uuid().nullable(),
  categoryName: z.string().nullable(),
  period: BudgetPeriod,
  periodStart: DateOnly,
  periodLabel: z.string(),
  amount: z.number().int().positive(),
  spentAmount: z.number().int(),
  pendingAmount: z.number().int(),
  usedPercent: z.number().int().min(0),
  /** Netto w PLN tego wydatku (`null`, gdy brakuje kursu waluty). */
  expenseNetAmountPln: z.number().int().nullable(),
  /** Czy wydatek jest już wliczony do wykonania. */
  counted: z.boolean(),
  /** Wykonanie po akceptacji tego wydatku (`null`, gdy brakuje kursu waluty). */
  afterApprovalAmount: z.number().int().nullable(),
  afterApprovalPercent: z.number().int().min(0).nullable(),
});
export type ExpenseBudgetImpact = z.infer<typeof ExpenseBudgetImpact>;

export const ExpenseBudgetImpactList = z.array(ExpenseBudgetImpact);
export type ExpenseBudgetImpactList = z.infer<typeof ExpenseBudgetImpactList>;

// ── Skrzynka ─────────────────────────────────────────────────────────────────

export const INBOX_ITEM_KINDS = ["BUDGET_THRESHOLD"] as const;
export const InboxItemKind = z.enum(INBOX_ITEM_KINDS);
export type InboxItemKind = (typeof INBOX_ITEM_KINDS)[number];

export const INBOX_STATUSES = ["active", "archived"] as const;
export const InboxStatus = z.enum(INBOX_STATUSES);
export type InboxStatus = (typeof INBOX_STATUSES)[number];

export const InboxBudgetAlert = z.object({
  id: z.uuid(),
  threshold: z.number().int(),
  spentAmount: z.number().int().min(0),
  budgetAmount: z.number().int().positive(),
  createdAt: z.string(),
  budgetId: z.uuid(),
  unitId: z.uuid(),
  unitName: z.string().nullable(),
  categoryId: z.uuid().nullable(),
  categoryName: z.string().nullable(),
  period: BudgetPeriod,
  periodStart: DateOnly,
  periodLabel: z.string(),
});
export type InboxBudgetAlert = z.infer<typeof InboxBudgetAlert>;

export const InboxItem = z.object({
  id: z.uuid(),
  kind: InboxItemKind,
  title: z.string(),
  body: z.string(),
  createdAt: z.string(),
  readAt: z.string().nullable(),
  archivedAt: z.string().nullable(),
  budgetAlert: InboxBudgetAlert.nullable(),
});
export type InboxItem = z.infer<typeof InboxItem>;

export const InboxList = z.array(InboxItem);
export type InboxList = z.infer<typeof InboxList>;

export const InboxListQuery = z.object({
  status: InboxStatus.default("active"),
  limit: PageLimit,
  cursor: PageCursor.optional(),
});
export type InboxListQuery = z.input<typeof InboxListQuery>;

export const InboxSummary = z.object({
  unreadCount: z.number().int().min(0),
});
export type InboxSummary = z.infer<typeof InboxSummary>;

export const UpdateInboxItemInput = z
  .object({
    read: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .refine(
    (value) => value.read !== undefined || value.archived !== undefined,
    "Podaj co najmniej jedno pole do zmiany",
  );
export type UpdateInboxItemInput = z.infer<typeof UpdateInboxItemInput>;
