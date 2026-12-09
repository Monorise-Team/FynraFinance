import "server-only";
import { can, scopeOf, type AccessScope, type PermissionSnapshot } from "@monorise-team/permissions";
import { FYNRAFINANCE_PERMISSIONS, type Currency, type ExpenseStatus } from "@fynrafinance/contracts";
import { z } from "zod";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";

export const EXPENSE_NOT_FOUND_MESSAGE = "Nie znaleziono wydatku";

export type ExpenseUnitScope =
  | { readonly type: "ORGANIZATION" }
  | { readonly type: "LIMITED"; readonly unitIds: readonly string[] }
  | { readonly type: "NONE" };

/** Sprawdza, czy efektywny zakres uprawnienia (`ORGANIZATION` albo `LIMITED` z `unitIds`) obejmuje jednostkę. */
export function scopeCoversUnit(scope: AccessScope | ExpenseUnitScope, unitId: string | null): boolean {
  if (scope.type === "ORGANIZATION") return true;
  if (scope.type === "NONE") return false;
  if (!unitId) return false;
  return scope.unitIds.includes(unitId);
}

/**
 * Zwraca łączny zakres odczytu wydatków innych osób:
 * suma zakresów `expenses.read`, `expenses.approve` oraz `entries.manage`.
 */
export function readableExpenseScope(snapshot: PermissionSnapshot): ExpenseUnitScope {
  const keys = FYNRAFINANCE_PERMISSIONS.keys;
  const scopes = [
    scopeOf(snapshot, keys["expenses.read"]),
    scopeOf(snapshot, keys["expenses.approve"]),
    scopeOf(snapshot, keys["entries.manage"]),
  ];

  const unitIds = new Set<string>();
  for (const scope of scopes) {
    if (scope.type === "ORGANIZATION") {
      return { type: "ORGANIZATION" };
    }
    if (scope.type === "LIMITED") {
      for (const unitId of scope.unitIds) {
        unitIds.add(unitId);
      }
    }
  }

  return unitIds.size > 0 ? { type: "LIMITED", unitIds: [...unitIds] } : { type: "NONE" };
}

/**
 * Czy zalogowana osoba może zobaczyć wydatek:
 * - autor zawsze widzi własny wydatek (w tym `DRAFT`),
 * - inne osoby tylko wydatek poza stanem `DRAFT`, którego jednostkę obejmuje zakres
 *   `expenses.read`, `expenses.approve` lub `entries.manage`.
 */
export function canSeeExpense(
  caller: Pick<Caller, "accountId">,
  snapshot: PermissionSnapshot,
  expense: { readonly accountId: string; readonly status: ExpenseStatus; readonly unitId: string | null },
): boolean {
  if (expense.accountId === caller.accountId) {
    return true;
  }
  if (expense.status === "DRAFT") {
    return false;
  }
  return scopeCoversUnit(readableExpenseScope(snapshot), expense.unitId);
}

export interface ExpenseActionFlags {
  readonly canEdit: boolean;
  readonly canSubmit: boolean;
  readonly canWithdraw: boolean;
  readonly canDelete: boolean;
  readonly canApprove: boolean;
  readonly canReject: boolean;
  readonly canSettle: boolean;
  readonly canChangeRate: boolean;
}

/** Wylicza flagi akcji na wydatku dla zalogowanej osoby na podstawie migawki uprawnień i stanu wydatku. */
export function computeExpenseActions(
  caller: Pick<Caller, "accountId">,
  snapshot: PermissionSnapshot,
  expense: {
    readonly accountId: string;
    readonly unitId: string | null;
    readonly status: ExpenseStatus;
    readonly currency: Currency;
    readonly exchangeRate: string | null;
  },
): ExpenseActionFlags {
  const keys = FYNRAFINANCE_PERMISSIONS.keys;
  const isAuthor = expense.accountId === caller.accountId;
  const approveCovers = scopeCoversUnit(scopeOf(snapshot, keys["expenses.approve"]), expense.unitId);
  const entriesCovers = scopeCoversUnit(scopeOf(snapshot, keys["entries.manage"]), expense.unitId);

  return {
    canEdit: isAuthor && (expense.status === "DRAFT" || expense.status === "REJECTED"),
    canSubmit: isAuthor && can(snapshot, keys["expenses.submit"]) && expense.status === "DRAFT",
    canWithdraw: isAuthor && expense.status === "SUBMITTED",
    canDelete: isAuthor && expense.status === "DRAFT",
    canApprove: !isAuthor && expense.status === "SUBMITTED" && approveCovers,
    canReject: !isAuthor && expense.status === "SUBMITTED" && approveCovers,
    canSettle:
      expense.status === "APPROVED" && entriesCovers && (expense.currency === "PLN" || expense.exchangeRate !== null),
    canChangeRate:
      (expense.status === "SUBMITTED" || expense.status === "APPROVED") && expense.currency !== "PLN" && entriesCovers,
  };
}

export interface ExpenseCursorPayload {
  readonly createdAt: string;
  readonly id: string;
}

const CursorPayloadSchema = z.object({
  createdAt: z.iso.datetime(),
  id: z.uuid(),
});

export function encodeExpenseCursor(payload: ExpenseCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeExpenseCursor(cursor: string): ExpenseCursorPayload {
  try {
    const raw = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    const parsed = CursorPayloadSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data;
    }
  } catch {
    // niżej wspólny błąd walidacji
  }
  throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawny kursor stronicowania", [
    { field: "cursor", message: "Niepoprawny kursor" },
  ]);
}
