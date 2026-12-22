import "server-only";
import {
  CreateExpenseCategoryInput,
  CreateExpenseInput,
  ExpenseCategoriesQuery,
  ExpenseListQuery,
  FYNRAFINANCE_PERMISSIONS,
  RejectExpenseInput,
  SetExchangeRateInput,
  UpdateExpenseCategoryInput,
  UpdateExpenseInput,
  type Expense,
  type ExpenseCategory,
  type ExpenseDocument,
  type ExpenseListItem,
  type PaginatedResult,
  type UnitsDirectory,
  type VatRate,
  documentRetentionUntil,
} from "@fynrafinance/contracts";
import { uuidv7 } from "@fynrafinance/db";
import { can, scopeOf, type PermissionSnapshot } from "@monorise-team/permissions";
import type { NextRequest } from "next/server";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { evaluateBudgetsForExpense } from "./budgets-service";
import {
  expandUnitSubtree,
  getOrganizationDirectory,
  listCoreUnits,
  tryGetOrganizationDirectory,
  tryGetOrganizationUnitNames,
  type OrganizationDirectory,
} from "./core-directory";
import { getDb } from "./db";
import { buildExpenseDocumentStorageKey, expenseDocumentDownloadUrl } from "./document-helpers";
import { deleteObjectBestEffort, parseDocumentUpload, streamDocumentDownload } from "./document-upload";
import {
  computeLineAmounts,
  computePlnAmounts,
  ExpenseMathError,
  formatRatePl,
  monthDateRange,
  normalizeMerchantTaxId,
  normalizeOptionalText,
  parseDateOnly,
  parseManualRate,
} from "./expense-math";
import {
  canSeeExpense,
  computeExpenseActions,
  decodeExpenseCursor,
  EXPENSE_NOT_FOUND_MESSAGE,
  readableExpenseScope,
  scopeCoversUnit,
} from "./expenses-access";
import type {
  ExpenseDetailRecord,
  ExpenseDocumentRecord,
  ExpenseListRecord,
  ExpensesStore,
  StoreLineInput,
} from "./expenses-store";
import { notifyExpenseDecided, notifyExpenseSubmitted, type ExpenseNotificationExpense } from "./expense-notifications";
import { prismaExpensesStore } from "./expenses-store-prisma";
import { deleteObject, putObject } from "./file-storage";
import { fetchNbpRateForDocument } from "./nbp-rates";
import {
  assertOrganizationWidePermission,
  assertPermission,
  assertProductAccess,
  getPermissionSnapshot,
} from "./permissions";
import { checkStorage, reportStorageChange } from "./storage-limit";

function queryParamsToRecord(searchParams: URLSearchParams): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    record[key] = value;
  }
  return record;
}

function runMath<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof ExpenseMathError) {
      throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
        { field: error.field, message: error.message },
      ]);
    }
    throw error;
  }
}

function assertUnitInOrganization(snapshot: PermissionSnapshot, unitId: string): void {
  if (!snapshot.units.some((unit) => unit.id === unitId)) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "unitId", message: "Nieznana jednostka firmy" },
    ]);
  }
}

function resolveAccountDisplayName(
  accountId: string,
  caller: Caller,
  directory: OrganizationDirectory | null,
): string | null {
  const fromDir = directory?.peopleByAccount.get(accountId.toLowerCase())?.fullName;
  if (fromDir) return fromDir;
  if (accountId === caller.accountId) {
    const fromSession = caller.session?.profile.name?.trim();
    if (fromSession) return fromSession;
  }
  return null;
}

function summarizeLines(lines: ExpenseListRecord["lines"]): {
  netAmount: number | null;
  vatAmount: number | null;
  grossAmount: number | null;
  netAmountPln: number | null;
  vatAmountPln: number | null;
  grossAmountPln: number | null;
} {
  if (lines.length === 0) {
    return {
      netAmount: null,
      vatAmount: null,
      grossAmount: null,
      netAmountPln: null,
      vatAmountPln: null,
      grossAmountPln: null,
    };
  }
  let netAmount = 0;
  let vatAmount = 0;
  let grossAmount = 0;
  let allHavePln = true;
  let netAmountPln = 0;
  let vatAmountPln = 0;
  let grossAmountPln = 0;

  for (const line of lines) {
    netAmount += line.netAmount;
    vatAmount += line.vatAmount;
    grossAmount += line.grossAmount;
    if (line.netAmountPln === null || line.vatAmountPln === null || line.grossAmountPln === null) {
      allHavePln = false;
    } else {
      netAmountPln += line.netAmountPln;
      vatAmountPln += line.vatAmountPln;
      grossAmountPln += line.grossAmountPln;
    }
  }

  return {
    netAmount,
    vatAmount,
    grossAmount,
    netAmountPln: allHavePln ? netAmountPln : null,
    vatAmountPln: allHavePln ? vatAmountPln : null,
    grossAmountPln: allHavePln ? grossAmountPln : null,
  };
}

function toExpenseListItem(
  record: ExpenseListRecord,
  caller: Caller,
  snapshot: PermissionSnapshot,
  directory: OrganizationDirectory | null,
  unitNames: ReadonlyMap<string, string>,
): ExpenseListItem {
  const totals = summarizeLines(record.lines);
  const actions = computeExpenseActions(caller, snapshot, record);
  return {
    id: record.id,
    accountId: record.accountId,
    employeeId: record.employeeId,
    authorName: resolveAccountDisplayName(record.accountId, caller, directory),
    unitId: record.unitId,
    unitName: record.unitId ? (unitNames.get(record.unitId) ?? null) : null,
    categoryId: record.categoryId,
    categoryName: record.categoryName,
    merchantName: record.merchantName,
    merchantTaxId: record.merchantTaxId,
    documentNumber: record.documentNumber,
    documentDate: record.documentDate,
    description: record.description,
    currency: record.currency,
    exchangeRate: record.exchangeRate,
    exchangeRateDate: record.exchangeRateDate,
    exchangeRateTable: record.exchangeRateTable,
    exchangeRateSource: record.exchangeRateSource,
    needsExchangeRate: record.currency !== "PLN" && record.exchangeRate === null,
    status: record.status,
    netAmount: totals.netAmount,
    vatAmount: totals.vatAmount,
    grossAmount: totals.grossAmount,
    netAmountPln: totals.netAmountPln,
    vatAmountPln: totals.vatAmountPln,
    grossAmountPln: totals.grossAmountPln,
    documentsCount: record.documentsCount,
    submittedAt: record.submittedAt,
    decidedByAccountId: record.decidedByAccountId,
    decidedAt: record.decidedAt,
    rejectionReason: record.rejectionReason,
    settledByAccountId: record.settledByAccountId,
    settledAt: record.settledAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...actions,
  };
}

function toExpenseDocumentDto(doc: ExpenseDocumentRecord): ExpenseDocument {
  return {
    id: doc.id,
    expenseId: doc.expenseId,
    fileName: doc.fileName,
    contentType: doc.contentType,
    sizeBytes: doc.sizeBytes,
    sha256: doc.sha256,
    uploadedByAccountId: doc.uploadedByAccountId,
    createdAt: doc.createdAt,
    downloadUrl: expenseDocumentDownloadUrl(doc.expenseId, doc.id),
  };
}

function toExpenseDto(
  record: ExpenseDetailRecord,
  caller: Caller,
  snapshot: PermissionSnapshot,
  directory: OrganizationDirectory | null,
  unitNames: ReadonlyMap<string, string>,
): Expense {
  const item = toExpenseListItem(record, caller, snapshot, directory, unitNames);
  return {
    ...item,
    retainUntil: documentRetentionUntil(item.documentDate),
    lines: record.lines.map((line) => ({ ...line })),
    documents: record.documents.map(toExpenseDocumentDto),
    events: record.events.map((event) => ({
      id: event.id,
      actorAccountId: event.actorAccountId,
      actorName: resolveAccountDisplayName(event.actorAccountId, caller, directory),
      type: event.type,
      note: event.note,
      createdAt: event.createdAt,
    })),
  };
}

async function hydrateExpense(
  record: ExpenseDetailRecord,
  caller: Caller,
  snapshot: PermissionSnapshot,
): Promise<Expense> {
  const [directory, unitNames] = await Promise.all([
    tryGetOrganizationDirectory(caller.organizationId),
    tryGetOrganizationUnitNames(caller),
  ]);
  return toExpenseDto(record, caller, snapshot, directory, unitNames);
}

async function resolveVisibleExpense(
  store: ExpensesStore,
  caller: Caller,
  expenseId: string,
): Promise<{ snapshot: PermissionSnapshot; expense: ExpenseDetailRecord }> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const expense = await store.findExpenseById(caller, expenseId);
  if (!expense || !canSeeExpense(caller, snapshot, expense)) {
    throw new ApiFailure(404, "NOT_FOUND", EXPENSE_NOT_FOUND_MESSAGE);
  }
  return { snapshot, expense };
}

function notificationExpense(record: ExpenseDetailRecord): ExpenseNotificationExpense {
  return {
    id: record.id,
    accountId: record.accountId,
    unitId: record.unitId,
    merchantName: record.merchantName,
    documentDate: record.documentDate,
    currency: record.currency,
    grossAmount: record.lines.reduce((sum, line) => sum + line.grossAmount, 0),
    submittedAt: record.submittedAt,
    decidedAt: record.decidedAt,
    rejectionReason: record.rejectionReason,
  };
}

function buildStoreLine(
  input: {
    readonly description?: string | null;
    readonly netAmount: number;
    readonly vatRate: VatRate;
    readonly vatAmount?: number;
  },
  currency: string,
): StoreLineInput {
  const computed = runMath(() =>
    computeLineAmounts({
      netAmount: input.netAmount,
      vatRate: input.vatRate,
      ...(input.vatAmount !== undefined ? { vatAmount: input.vatAmount } : {}),
    }),
  );
  const isPln = currency === "PLN";
  return {
    description: normalizeOptionalText(input.description),
    netAmount: computed.netAmount,
    vatRate: computed.vatRate,
    vatAmount: computed.vatAmount,
    grossAmount: computed.grossAmount,
    netAmountPln: isPln ? computed.netAmount : null,
    vatAmountPln: isPln ? computed.vatAmount : null,
    grossAmountPln: isPln ? computed.grossAmount : null,
  };
}

// ── Jednostki firmy ──────────────────────────────────────────────────────────

export async function listUnitsDirectory(caller: Caller): Promise<UnitsDirectory> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const [units, directory] = await Promise.all([
    listCoreUnits(caller),
    getOrganizationDirectory(caller.organizationId),
  ]);
  const activeIds = new Set(units.map((unit) => unit.id));
  const rawEmployeeUnits = caller.employeeId ? (directory.unitsByEmployee.get(caller.employeeId) ?? []) : [];
  const myUnitIds = rawEmployeeUnits.filter((unitId) => activeIds.has(unitId));
  return { units, myUnitIds };
}

// ── Kategorie wydatków ───────────────────────────────────────────────────────

export async function listExpenseCategories(
  caller: Caller,
  searchParams: URLSearchParams,
  store: ExpensesStore = prismaExpensesStore,
): Promise<ExpenseCategory[]> {
  const query = ExpenseCategoriesQuery.parse(queryParamsToRecord(searchParams));
  const includeInactive = query.includeInactive === "true";
  if (includeInactive) {
    await assertOrganizationWidePermission(caller, FYNRAFINANCE_PERMISSIONS.keys["settings.manage"]);
  } else {
    const snapshot = await getPermissionSnapshot(caller);
    assertProductAccess(snapshot);
  }
  return store.listCategories(caller, { includeInactive });
}

export async function createExpenseCategory(
  caller: Caller,
  raw: unknown,
  store: ExpensesStore = prismaExpensesStore,
): Promise<ExpenseCategory> {
  await assertOrganizationWidePermission(caller, FYNRAFINANCE_PERMISSIONS.keys["settings.manage"]);
  const input = CreateExpenseCategoryInput.parse(raw);
  return store.createCategory(caller, input);
}

export async function updateExpenseCategory(
  caller: Caller,
  categoryId: string,
  raw: unknown,
  store: ExpensesStore = prismaExpensesStore,
): Promise<ExpenseCategory> {
  await assertOrganizationWidePermission(caller, FYNRAFINANCE_PERMISSIONS.keys["settings.manage"]);
  const input = UpdateExpenseCategoryInput.parse(raw);
  const updated = await store.updateCategory(caller, categoryId, input);
  if (!updated) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono kategorii wydatku");
  }
  return updated;
}

export async function deleteExpenseCategory(
  caller: Caller,
  categoryId: string,
  store: ExpensesStore = prismaExpensesStore,
): Promise<void> {
  await assertOrganizationWidePermission(caller, FYNRAFINANCE_PERMISSIONS.keys["settings.manage"]);
  const deleted = await store.deleteCategory(caller, categoryId);
  if (!deleted) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono kategorii wydatku");
  }
}

// ── Wydatki ──────────────────────────────────────────────────────────────────

export async function listExpenses(
  caller: Caller,
  searchParams: URLSearchParams,
  store: ExpensesStore = prismaExpensesStore,
): Promise<PaginatedResult<ExpenseListItem>> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const query = ExpenseListQuery.parse(queryParamsToRecord(searchParams));
  const cursor = query.cursor ? decodeExpenseCursor(query.cursor) : undefined;
  const unitIds = query.unitId ? expandUnitSubtree(query.unitId, snapshot.units) : undefined;
  const monthRange = query.month ? monthDateRange(query.month) : undefined;

  const page = await store.listExpenses(caller, {
    scope: query.scope,
    readableScope: readableExpenseScope(snapshot),
    status: query.status,
    unitIds,
    categoryId: query.categoryId,
    accountId: query.accountId,
    documentDateStart: monthRange?.start,
    documentDateEnd: monthRange?.end,
    limit: query.limit,
    cursor,
  });

  const [directory, unitNames] = await Promise.all([
    tryGetOrganizationDirectory(caller.organizationId),
    tryGetOrganizationUnitNames(caller),
  ]);

  return {
    items: page.items.map((item) => toExpenseListItem(item, caller, snapshot, directory, unitNames)),
    nextCursor: page.nextCursor,
  };
}

export async function createExpense(
  caller: Caller,
  raw: unknown,
  store: ExpensesStore = prismaExpensesStore,
): Promise<Expense> {
  const snapshot = await assertPermission(caller, FYNRAFINANCE_PERMISSIONS.keys["expenses.submit"]);
  const input = CreateExpenseInput.parse(raw);

  if (input.unitId) {
    assertUnitInOrganization(snapshot, input.unitId);
  }
  const taxId = runMath(() => normalizeMerchantTaxId(input.merchantTaxId));
  const line = input.lines && input.lines.length > 0 ? buildStoreLine(input.lines[0]!, input.currency) : null;

  const created = await store.createExpense(caller, {
    unitId: input.unitId ?? null,
    categoryId: input.categoryId ?? null,
    merchantName: normalizeOptionalText(input.merchantName),
    merchantTaxId: taxId,
    documentNumber: normalizeOptionalText(input.documentNumber),
    documentDate: input.documentDate ? parseDateOnly(input.documentDate) : null,
    description: normalizeOptionalText(input.description),
    currency: input.currency,
    line,
  });

  return hydrateExpense(created, caller, snapshot);
}

export async function getExpense(
  caller: Caller,
  expenseId: string,
  store: ExpensesStore = prismaExpensesStore,
): Promise<Expense> {
  const { snapshot, expense } = await resolveVisibleExpense(store, caller, expenseId);
  return hydrateExpense(expense, caller, snapshot);
}

export async function updateExpense(
  caller: Caller,
  expenseId: string,
  raw: unknown,
  store: ExpensesStore = prismaExpensesStore,
): Promise<Expense> {
  const { snapshot, expense } = await resolveVisibleExpense(store, caller, expenseId);
  if (expense.accountId !== caller.accountId) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Tylko autor może edytować swój wydatek");
  }
  if (expense.status !== "DRAFT" && expense.status !== "REJECTED") {
    throw new ApiFailure(409, "CONFLICT", "Edytować można wyłącznie szkic lub odrzucony wydatek");
  }

  const input = UpdateExpenseInput.parse(raw);
  if (input.unitId) {
    assertUnitInOrganization(snapshot, input.unitId);
  }

  const nextCurrency = input.currency ?? expense.currency;
  const currencyChanged = input.currency !== undefined && input.currency !== expense.currency;
  const documentDateChanged = input.documentDate !== undefined && input.documentDate !== expense.documentDate;

  const taxId =
    input.merchantTaxId !== undefined ? runMath(() => normalizeMerchantTaxId(input.merchantTaxId)) : undefined;

  const clearExchangeRate = nextCurrency === "PLN" || currencyChanged || documentDateChanged;

  const linesReplacement =
    input.lines !== undefined ? input.lines.map((line) => buildStoreLine(line, nextCurrency)) : undefined;

  const updateExistingLinesPln =
    linesReplacement === undefined && currencyChanged
      ? { mode: nextCurrency === "PLN" ? ("EQUAL_DOCUMENT" as const) : ("CLEAR" as const) }
      : undefined;

  const updated = await store.updateExpense(caller, expense.id, {
    expectedStatus: expense.status,
    ...(input.unitId !== undefined ? { unitId: input.unitId } : {}),
    ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
    ...(input.merchantName !== undefined ? { merchantName: normalizeOptionalText(input.merchantName) } : {}),
    ...(taxId !== undefined ? { merchantTaxId: taxId } : {}),
    ...(input.documentNumber !== undefined ? { documentNumber: normalizeOptionalText(input.documentNumber) } : {}),
    ...(input.documentDate !== undefined
      ? { documentDate: input.documentDate ? parseDateOnly(input.documentDate) : null }
      : {}),
    ...(input.description !== undefined ? { description: normalizeOptionalText(input.description) } : {}),
    ...(input.currency !== undefined ? { currency: input.currency } : {}),
    clearExchangeRate,
    ...(linesReplacement !== undefined ? { linesReplacement } : {}),
    ...(updateExistingLinesPln !== undefined ? { updateExistingLinesPln } : {}),
  });

  if (!updated) {
    throw new ApiFailure(409, "CONFLICT", "Stan wydatku zmienił się w trakcie edycji");
  }
  return hydrateExpense(updated, caller, snapshot);
}

export async function deleteExpense(
  caller: Caller,
  expenseId: string,
  store: ExpensesStore = prismaExpensesStore,
): Promise<void> {
  const { expense } = await resolveVisibleExpense(store, caller, expenseId);
  if (expense.accountId !== caller.accountId) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Tylko autor może usunąć swój szkic wydatku");
  }
  if (expense.status !== "DRAFT") {
    throw new ApiFailure(409, "CONFLICT", "Usunąć można wyłącznie szkic wydatku");
  }

  for (const doc of expense.documents) {
    await deleteObject(doc.storageKey);
  }

  const deleted = await store.deleteDraftExpense(caller, expense.id);
  if (!deleted) {
    throw new ApiFailure(409, "CONFLICT", "Nie udało się usunąć szkicu wydatku");
  }
  if (expense.documents.length > 0) reportStorageChange(caller.organizationId);
}

// ── Obieg akceptacji i rozliczenia ───────────────────────────────────────────

export async function submitExpense(
  caller: Caller,
  expenseId: string,
  store: ExpensesStore = prismaExpensesStore,
): Promise<Expense> {
  const { snapshot, expense } = await resolveVisibleExpense(store, caller, expenseId);
  if (expense.accountId !== caller.accountId) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Tylko autor może złożyć swój wydatek");
  }
  if (!can(snapshot, FYNRAFINANCE_PERMISSIONS.keys["expenses.submit"])) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do składania wydatków");
  }
  if (expense.status !== "DRAFT") {
    throw new ApiFailure(409, "CONFLICT", "Złożyć można wyłącznie szkic wydatku");
  }

  const details: { field: string; message: string }[] = [];
  if (!expense.unitId) details.push({ field: "unitId", message: "Wybierz jednostkę firmy" });
  if (!expense.categoryId || expense.categoryActive === false) {
    details.push({ field: "categoryId", message: "Wybierz aktywną kategorię wydatku" });
  }
  if (!expense.merchantName) details.push({ field: "merchantName", message: "Podaj kontrahenta" });
  if (!expense.documentDate) details.push({ field: "documentDate", message: "Podaj datę dokumentu" });
  const totalGross = expense.lines.reduce((sum, line) => sum + line.grossAmount, 0);
  if (expense.lines.length === 0 || totalGross <= 0) {
    details.push({ field: "lines", message: "Dodaj pozycję z kwotą brutto większą od zera" });
  }
  if (details.length > 0) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Uzupełnij wymagane pola przed złożeniem wydatku", details);
  }

  let exchangeRate = null;
  let exchangeRateDate: Date | null = null;
  let exchangeRateTable: string | null = null;
  let exchangeRateSource: "NBP" | null = null;
  let linePlnUpdates: {
    readonly lineId: string;
    readonly netAmountPln: number | null;
    readonly vatAmountPln: number | null;
    readonly grossAmountPln: number | null;
  }[];

  if (expense.currency === "PLN") {
    linePlnUpdates = expense.lines.map((line) => ({
      lineId: line.id,
      netAmountPln: line.netAmount,
      vatAmountPln: line.vatAmount,
      grossAmountPln: line.grossAmount,
    }));
  } else {
    const nbpRate = await fetchNbpRateForDocument(getDb(), expense.currency, expense.documentDate!);
    if (nbpRate) {
      exchangeRate = nbpRate.rate;
      exchangeRateDate = parseDateOnly(nbpRate.date);
      exchangeRateTable = nbpRate.tableNumber;
      exchangeRateSource = "NBP";
      linePlnUpdates = expense.lines.map((line) => {
        const pln = runMath(() => computePlnAmounts(line, nbpRate.rate));
        return {
          lineId: line.id,
          netAmountPln: pln.netAmountPln,
          vatAmountPln: pln.vatAmountPln,
          grossAmountPln: pln.grossAmountPln,
        };
      });
    } else {
      linePlnUpdates = expense.lines.map((line) => ({
        lineId: line.id,
        netAmountPln: null,
        vatAmountPln: null,
        grossAmountPln: null,
      }));
    }
  }

  const submitted = await store.submitExpense(caller, expense.id, {
    exchangeRate,
    exchangeRateDate,
    exchangeRateTable,
    exchangeRateSource,
    linePlnUpdates,
  });

  if (!submitted) {
    throw new ApiFailure(409, "CONFLICT", "Stan wydatku zmienił się w trakcie składania");
  }
  await notifyExpenseSubmitted({
    organizationId: caller.organizationId,
    expense: notificationExpense(submitted),
    units: snapshot.units,
    directory: await tryGetOrganizationDirectory(caller.organizationId),
  });
  return hydrateExpense(submitted, caller, snapshot);
}

export async function withdrawExpense(
  caller: Caller,
  expenseId: string,
  store: ExpensesStore = prismaExpensesStore,
): Promise<Expense> {
  const { snapshot, expense } = await resolveVisibleExpense(store, caller, expenseId);
  if (expense.accountId !== caller.accountId) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Tylko autor może wycofać swój wydatek");
  }
  if (expense.status !== "SUBMITTED") {
    throw new ApiFailure(409, "CONFLICT", "Wycofać do szkicu można wyłącznie wydatek złożony");
  }

  const withdrawn = await store.withdrawExpense(caller, expense.id);
  if (!withdrawn) {
    throw new ApiFailure(409, "CONFLICT", "Stan wydatku zmienił się w trakcie wycofywania");
  }
  return hydrateExpense(withdrawn, caller, snapshot);
}

export async function approveExpense(
  caller: Caller,
  expenseId: string,
  store: ExpensesStore = prismaExpensesStore,
): Promise<Expense> {
  const { snapshot, expense } = await resolveVisibleExpense(store, caller, expenseId);
  if (expense.accountId === caller.accountId) {
    throw new ApiFailure(403, "SELF_APPROVAL_FORBIDDEN", "Nie możesz zaakceptować własnego wydatku");
  }
  if (!scopeCoversUnit(scopeOf(snapshot, FYNRAFINANCE_PERMISSIONS.keys["expenses.approve"]), expense.unitId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do akceptacji wydatków w tej jednostce");
  }
  if (expense.status !== "SUBMITTED") {
    throw new ApiFailure(409, "CONFLICT", "Zaakceptować można wyłącznie złożony wydatek");
  }

  const approved = await store.approveExpense(caller, expense.id);
  if (!approved) {
    throw new ApiFailure(409, "CONFLICT", "Stan wydatku zmienił się w trakcie akceptacji");
  }
  await notifyExpenseDecided({
    organizationId: caller.organizationId,
    expense: notificationExpense(approved),
    decision: "APPROVED",
    deciderAccountId: caller.accountId,
    directory: await tryGetOrganizationDirectory(caller.organizationId),
  });
  await evaluateBudgetsForExpense(caller, snapshot, approved);
  return hydrateExpense(approved, caller, snapshot);
}

export async function rejectExpense(
  caller: Caller,
  expenseId: string,
  raw: unknown,
  store: ExpensesStore = prismaExpensesStore,
): Promise<Expense> {
  const { snapshot, expense } = await resolveVisibleExpense(store, caller, expenseId);
  if (expense.accountId === caller.accountId) {
    throw new ApiFailure(403, "SELF_APPROVAL_FORBIDDEN", "Nie możesz odrzucić własnego wydatku");
  }
  if (!scopeCoversUnit(scopeOf(snapshot, FYNRAFINANCE_PERMISSIONS.keys["expenses.approve"]), expense.unitId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do odrzucania wydatków w tej jednostce");
  }
  if (expense.status !== "SUBMITTED") {
    throw new ApiFailure(409, "CONFLICT", "Odrzucić można wyłącznie złożony wydatek");
  }

  const input = RejectExpenseInput.parse(raw);
  const rejected = await store.rejectExpense(caller, expense.id, input.reason);
  if (!rejected) {
    throw new ApiFailure(409, "CONFLICT", "Stan wydatku zmienił się w trakcie odrzucania");
  }
  await notifyExpenseDecided({
    organizationId: caller.organizationId,
    expense: notificationExpense(rejected),
    decision: "REJECTED",
    deciderAccountId: caller.accountId,
    directory: await tryGetOrganizationDirectory(caller.organizationId),
  });
  return hydrateExpense(rejected, caller, snapshot);
}

export async function settleExpense(
  caller: Caller,
  expenseId: string,
  store: ExpensesStore = prismaExpensesStore,
): Promise<Expense> {
  const { snapshot, expense } = await resolveVisibleExpense(store, caller, expenseId);
  if (!scopeCoversUnit(scopeOf(snapshot, FYNRAFINANCE_PERMISSIONS.keys["entries.manage"]), expense.unitId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do rozliczania wydatków w tej jednostce");
  }
  if (expense.status !== "APPROVED") {
    throw new ApiFailure(409, "CONFLICT", "Rozliczyć można wyłącznie zaakceptowany wydatek");
  }
  if (expense.currency !== "PLN" && expense.exchangeRate === null) {
    throw new ApiFailure(409, "EXCHANGE_RATE_REQUIRED", "Wydatek walutowy wymaga kursu waluty przed rozliczeniem");
  }

  const settled = await store.settleExpense(caller, expense.id, expense.currency !== "PLN");
  if (!settled) {
    throw new ApiFailure(409, "CONFLICT", "Stan wydatku zmienił się w trakcie rozliczania");
  }
  return hydrateExpense(settled, caller, snapshot);
}

export async function setExpenseExchangeRate(
  caller: Caller,
  expenseId: string,
  raw: unknown,
  store: ExpensesStore = prismaExpensesStore,
): Promise<Expense> {
  const { snapshot, expense } = await resolveVisibleExpense(store, caller, expenseId);
  if (!scopeCoversUnit(scopeOf(snapshot, FYNRAFINANCE_PERMISSIONS.keys["entries.manage"]), expense.unitId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do zmiany kursu w tej jednostce");
  }
  if (expense.currency === "PLN") {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "rate", message: "Kurs waluty dotyczy wyłącznie wydatków w walucie obcej" },
    ]);
  }
  if (expense.status !== "SUBMITTED" && expense.status !== "APPROVED") {
    throw new ApiFailure(409, "CONFLICT", "Kurs można ustawić wyłącznie dla złożonego lub zaakceptowanego wydatku");
  }

  const input = SetExchangeRateInput.parse(raw);
  const rateDecimal = runMath(() => parseManualRate(input.rate));
  const linePlnUpdates = expense.lines.map((line) => {
    const pln = runMath(() => computePlnAmounts(line, rateDecimal));
    return {
      lineId: line.id,
      netAmountPln: pln.netAmountPln,
      vatAmountPln: pln.vatAmountPln,
      grossAmountPln: pln.grossAmountPln,
    };
  });

  const previousLabel = expense.exchangeRate ? formatRatePl(expense.exchangeRate) : "—";
  const nextLabel = formatRatePl(rateDecimal);
  const note = `${previousLabel} → ${nextLabel}`;

  const updated = await store.updateExchangeRate(caller, expense.id, {
    expectedStatus: expense.status,
    exchangeRate: rateDecimal,
    exchangeRateDate: parseDateOnly(input.date),
    note,
    linePlnUpdates,
  });

  if (!updated) {
    throw new ApiFailure(409, "CONFLICT", "Stan wydatku zmienił się w trakcie zapisywania kursu");
  }
  if (updated.status === "APPROVED") {
    await evaluateBudgetsForExpense(caller, snapshot, updated);
  }
  return hydrateExpense(updated, caller, snapshot);
}

// ── Dokumenty wydatków ───────────────────────────────────────────────────────

export async function uploadExpenseDocument(
  caller: Caller,
  expenseId: string,
  request: NextRequest,
  store: ExpensesStore = prismaExpensesStore,
): Promise<ExpenseDocument> {
  const { expense } = await resolveVisibleExpense(store, caller, expenseId);
  if (expense.accountId !== caller.accountId) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Tylko autor może dodać dokument do wydatku");
  }
  if (expense.status !== "DRAFT" && expense.status !== "REJECTED") {
    throw new ApiFailure(409, "CONFLICT", "Dokumenty można dodawać wyłącznie do szkicu lub odrzuconego wydatku");
  }

  const upload = await parseDocumentUpload(request);
  const allowance = await checkStorage(caller, upload.bytes.byteLength);

  const documentId = uuidv7();
  const storageKey = buildExpenseDocumentStorageKey({
    organizationId: caller.organizationId,
    expenseId: expense.id,
    documentId,
  });

  await putObject(storageKey, upload.bytes, upload.contentType);

  let created: ExpenseDocumentRecord;
  try {
    created = await store.createExpenseDocument(caller, expense.id, {
      id: documentId,
      fileName: upload.fileName,
      contentType: upload.contentType,
      sizeBytes: upload.bytes.byteLength,
      sha256: upload.sha256,
      storageKey,
      allowance,
    });
  } catch (error) {
    await deleteObjectBestEffort(storageKey, documentId);
    throw error;
  }
  reportStorageChange(caller.organizationId);

  return toExpenseDocumentDto(created);
}

export async function downloadExpenseDocument(
  caller: Caller,
  expenseId: string,
  documentId: string,
  request: NextRequest,
  store: ExpensesStore = prismaExpensesStore,
): Promise<Response> {
  const { expense } = await resolveVisibleExpense(store, caller, expenseId);
  const doc = expense.documents.find((entry) => entry.id === documentId);
  if (!doc) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono dokumentu");
  }

  return streamDocumentDownload(doc, request);
}

export async function deleteExpenseDocument(
  caller: Caller,
  expenseId: string,
  documentId: string,
  store: ExpensesStore = prismaExpensesStore,
): Promise<void> {
  const { expense } = await resolveVisibleExpense(store, caller, expenseId);
  if (expense.accountId !== caller.accountId) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Tylko autor może usunąć dokument z wydatku");
  }
  if (expense.status !== "DRAFT" && expense.status !== "REJECTED") {
    throw new ApiFailure(409, "CONFLICT", "Dokumenty można usuwać wyłącznie ze szkicu lub odrzuconego wydatku");
  }

  const removed = await store.deleteExpenseDocument(caller, expense.id, documentId);
  if (!removed) {
    throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono dokumentu");
  }

  reportStorageChange(caller.organizationId);
  await deleteObjectBestEffort(removed.storageKey, documentId);
}
