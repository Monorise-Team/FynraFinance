import "server-only";
import {
  CreateIncomeCategoryInput,
  CreateIncomeInput,
  FYNRAFINANCE_PERMISSIONS,
  IncomeCategoriesQuery,
  IncomeListQuery,
  SetExchangeRateInput,
  UpdateIncomeCategoryInput,
  UpdateIncomeInput,
  type Currency,
  type DocumentContentType,
  type ExchangeRateSource,
  type Income,
  type IncomeCategory,
  type IncomeDocument,
  type IncomeLineInput,
  type IncomeListItem,
  type PaginatedResult,
  documentRetentionUntil,
} from "@fynrafinance/contracts";
import { ensureDefaultIncomeCategories, Prisma, uuidv7, withUser, type Tx } from "@fynrafinance/db";
import { scopeOf, type PermissionSnapshot } from "@monorise-team/permissions";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { ApiFailure } from "./api";
import { recordAuditEntry } from "./audit-log";
import type { Caller } from "./auth";
import {
  expandUnitSubtree,
  tryGetOrganizationDirectory,
  tryGetOrganizationUnitNames,
  type OrganizationDirectory,
} from "./core-directory";
import { getDb } from "./db";
import { buildIncomeDocumentStorageKey } from "./document-helpers";
import { deleteObjectBestEffort, parseDocumentUpload, streamDocumentDownload } from "./document-upload";
import {
  computeLineAmounts,
  computePlnAmounts,
  DB_TO_VAT_RATE,
  ExpenseMathError,
  formatDateOnly,
  monthDateRange,
  normalizeMerchantTaxId,
  normalizeOptionalText,
  parseDateOnly,
  parseManualRate,
  VAT_RATE_TO_DB,
} from "./expense-math";
import { scopeCoversUnit, type ExpenseUnitScope } from "./expenses-access";
import { putObject } from "./file-storage";
import { fetchNbpRateForDocument } from "./nbp-rates";
import { assertOrganizationWidePermission, assertProductAccess, getPermissionSnapshot } from "./permissions";
import { assertSelectableProject, PROJECT_SELECT, toProjectRef, visibleProject } from "./projects-service";
import { checkStorage, claimStorage, reportStorageChange } from "./storage-limit";

export const INCOME_NOT_FOUND_MESSAGE = "Nie znaleziono przychodu";
const INCOME_CATEGORY_NOT_FOUND_MESSAGE = "Nie znaleziono kategorii przychodu";
const MAX_CATEGORY_POSITION = 10_000;

const KEYS = FYNRAFINANCE_PERMISSIONS.keys;

// ── Zakresy i pomocnicze ─────────────────────────────────────────────────────

/** Jednostki, w których osoba widzi przychody: suma zakresów `reports.read` i `entries.manage`. */
export function readableIncomeScope(snapshot: PermissionSnapshot): ExpenseUnitScope {
  const unitIds = new Set<string>();
  for (const scope of [scopeOf(snapshot, KEYS["reports.read"]), scopeOf(snapshot, KEYS["entries.manage"])]) {
    if (scope.type === "ORGANIZATION") return { type: "ORGANIZATION" };
    if (scope.type === "LIMITED") for (const unitId of scope.unitIds) unitIds.add(unitId);
  }
  return unitIds.size > 0 ? { type: "LIMITED", unitIds: [...unitIds] } : { type: "NONE" };
}

function canManageIncomeUnit(snapshot: PermissionSnapshot, unitId: string): boolean {
  return scopeCoversUnit(scopeOf(snapshot, KEYS["entries.manage"]), unitId);
}

function assertCanManageUnit(snapshot: PermissionSnapshot, unitId: string): void {
  if (!canManageIncomeUnit(snapshot, unitId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do przychodów w tej jednostce");
  }
}

function assertUnitInOrganization(snapshot: PermissionSnapshot, unitId: string): void {
  if (!snapshot.units.some((unit) => unit.id === unitId)) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "unitId", message: "Nieznana jednostka firmy" },
    ]);
  }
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

function queryParamsToRecord(searchParams: URLSearchParams): Record<string, string> {
  return Object.fromEntries(searchParams.entries());
}

function isPrismaErrorCode(error: unknown, code: string): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

function toBigIntOrNull(value: number | null): bigint | null {
  return value === null ? null : BigInt(value);
}

// ── Rekordy z bazy ───────────────────────────────────────────────────────────

const INCOME_DETAIL_INCLUDE = {
  category: { select: { name: true } },
  project: { select: PROJECT_SELECT },
  lines: { orderBy: { position: "asc" } },
  documents: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
} satisfies Prisma.IncomeInclude;

type IncomeRow = Prisma.IncomeGetPayload<{ include: typeof INCOME_DETAIL_INCLUDE }>;

interface LineAmounts {
  readonly description: string | null;
  readonly netAmount: number;
  readonly vatRate: IncomeLineInput["vatRate"];
  readonly vatAmount: number;
  readonly grossAmount: number;
  readonly netAmountPln: number | null;
  readonly vatAmountPln: number | null;
  readonly grossAmountPln: number | null;
}

function lineFromRow(
  row: IncomeRow["lines"][number],
): LineAmounts & { readonly id: string; readonly position: number } {
  return {
    id: row.id,
    position: row.position,
    description: row.description,
    netAmount: Number(row.netAmount),
    vatRate: DB_TO_VAT_RATE[row.vatRate],
    vatAmount: Number(row.vatAmount),
    grossAmount: Number(row.grossAmount),
    netAmountPln: row.netAmountPln === null ? null : Number(row.netAmountPln),
    vatAmountPln: row.vatAmountPln === null ? null : Number(row.vatAmountPln),
    grossAmountPln: row.grossAmountPln === null ? null : Number(row.grossAmountPln),
  };
}

function incomeDocumentDownloadUrl(incomeId: string, documentId: string): string {
  return `/api/v1/incomes/${encodeURIComponent(incomeId)}/documents/${encodeURIComponent(documentId)}`;
}

function toDocumentDto(doc: IncomeRow["documents"][number]): IncomeDocument {
  return {
    id: doc.id,
    incomeId: doc.incomeId,
    fileName: doc.fileName,
    contentType: doc.contentType as DocumentContentType,
    sizeBytes: doc.sizeBytes,
    sha256: doc.sha256,
    uploadedByAccountId: doc.uploadedByAccountId,
    createdAt: doc.createdAt.toISOString(),
    downloadUrl: incomeDocumentDownloadUrl(doc.incomeId, doc.id),
  };
}

function sumLines(lines: readonly LineAmounts[]) {
  let netAmount = 0;
  let vatAmount = 0;
  let grossAmount = 0;
  let netAmountPln = 0;
  let vatAmountPln = 0;
  let grossAmountPln = 0;
  let allPln = true;
  for (const line of lines) {
    netAmount += line.netAmount;
    vatAmount += line.vatAmount;
    grossAmount += line.grossAmount;
    if (line.netAmountPln === null || line.vatAmountPln === null || line.grossAmountPln === null) {
      allPln = false;
    } else {
      netAmountPln += line.netAmountPln;
      vatAmountPln += line.vatAmountPln;
      grossAmountPln += line.grossAmountPln;
    }
  }
  const hasPln = allPln && lines.length > 0;
  return {
    netAmount,
    vatAmount,
    grossAmount,
    netAmountPln: hasPln ? netAmountPln : null,
    vatAmountPln: hasPln ? vatAmountPln : null,
    grossAmountPln: hasPln ? grossAmountPln : null,
  };
}

interface IncomeViewContext {
  readonly caller: Caller;
  readonly snapshot: PermissionSnapshot;
  readonly directory: OrganizationDirectory | null;
  readonly unitNames: ReadonlyMap<string, string>;
}

async function loadViewContext(caller: Caller, snapshot: PermissionSnapshot): Promise<IncomeViewContext> {
  const [directory, unitNames] = await Promise.all([
    tryGetOrganizationDirectory(caller.organizationId),
    tryGetOrganizationUnitNames(caller),
  ]);
  return { caller, snapshot, directory, unitNames };
}

function accountName(accountId: string, context: IncomeViewContext): string | null {
  const fromDirectory = context.directory?.peopleByAccount.get(accountId.toLowerCase())?.fullName;
  if (fromDirectory) return fromDirectory;
  if (accountId === context.caller.accountId) return context.caller.session?.profile.name?.trim() || null;
  return null;
}

function toIncomeListItem(
  row: Omit<IncomeRow, "project" | "documents"> & { documentsCount: number },
  context: IncomeViewContext,
) {
  const lines = row.lines.map(lineFromRow);
  const totals = sumLines(lines);
  const canManage = canManageIncomeUnit(context.snapshot, row.unitId);
  const currency = row.currency as Currency;
  const item: IncomeListItem = {
    id: row.id,
    unitId: row.unitId,
    unitName: context.unitNames.get(row.unitId) ?? null,
    categoryId: row.categoryId,
    categoryName: row.category.name,
    customerName: row.customerName,
    customerTaxId: row.customerTaxId,
    documentNumber: row.documentNumber,
    documentDate: formatDateOnly(row.documentDate)!,
    description: row.description,
    currency,
    exchangeRate: row.exchangeRate ? row.exchangeRate.toString() : null,
    exchangeRateDate: formatDateOnly(row.exchangeRateDate),
    exchangeRateTable: row.exchangeRateTable,
    exchangeRateSource: row.exchangeRateSource as ExchangeRateSource | null,
    needsExchangeRate: currency !== "PLN" && row.exchangeRate === null,
    ...totals,
    documentsCount: row.documentsCount,
    createdByAccountId: row.createdByAccountId,
    createdByName: accountName(row.createdByAccountId, context),
    updatedByAccountId: row.updatedByAccountId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canEdit: canManage,
    canDelete: canManage,
    canChangeRate: canManage && currency !== "PLN",
  };
  return { item, lines };
}

function toIncomeDto(row: IncomeRow, context: IncomeViewContext): Income {
  const { item, lines } = toIncomeListItem({ ...row, documentsCount: row.documents.length }, context);
  return {
    ...item,
    project: visibleProject(context.snapshot, row.unitId, toProjectRef(row.project)),
    retainUntil: documentRetentionUntil(item.documentDate) ?? item.documentDate,
    lines: lines.map((line) => ({ ...line })),
    documents: row.documents.map(toDocumentDto),
  };
}

/** Przychód widoczny dla osoby (`404`, gdy go nie ma albo jednostka jest poza zakresem odczytu). */
async function resolveVisibleIncome(
  caller: Caller,
  incomeId: string,
): Promise<{ snapshot: PermissionSnapshot; row: IncomeRow }> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const readable = readableIncomeScope(snapshot);
  if (readable.type === "NONE") throw new ApiFailure(404, "NOT_FOUND", INCOME_NOT_FOUND_MESSAGE);
  const row = await withUser(getDb(), caller, (tx) =>
    tx.income.findUnique({ where: { id: incomeId }, include: INCOME_DETAIL_INCLUDE }),
  );
  if (!row || !scopeCoversUnit(readable, row.unitId)) {
    throw new ApiFailure(404, "NOT_FOUND", INCOME_NOT_FOUND_MESSAGE);
  }
  return { snapshot, row };
}

async function assertActiveIncomeCategory(tx: Tx, categoryId: string): Promise<void> {
  const category = await tx.incomeCategory.findFirst({ where: { id: categoryId, active: true }, select: { id: true } });
  if (!category) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "categoryId", message: "Wybrana kategoria nie istnieje lub jest nieaktywna" },
    ]);
  }
}

// ── Kwoty i kurs waluty ──────────────────────────────────────────────────────

function buildLine(input: IncomeLineInput): Omit<LineAmounts, "netAmountPln" | "vatAmountPln" | "grossAmountPln"> {
  const computed = runMath(() =>
    computeLineAmounts({
      netAmount: input.netAmount,
      vatRate: input.vatRate,
      ...(input.vatAmount !== undefined ? { vatAmount: input.vatAmount } : {}),
    }),
  );
  if (computed.grossAmount <= 0) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "lines", message: "Kwota brutto przychodu musi być większa od zera" },
    ]);
  }
  return {
    description: normalizeOptionalText(input.description),
    netAmount: computed.netAmount,
    vatRate: computed.vatRate,
    vatAmount: computed.vatAmount,
    grossAmount: computed.grossAmount,
  };
}

interface RateFields {
  readonly exchangeRate: Prisma.Decimal | null;
  readonly exchangeRateDate: Date | null;
  readonly exchangeRateTable: string | null;
  readonly exchangeRateSource: ExchangeRateSource | null;
}

const NO_RATE: RateFields = {
  exchangeRate: null,
  exchangeRateDate: null,
  exchangeRateTable: null,
  exchangeRateSource: null,
};

/** Średni kurs NBP z ostatniego dnia roboczego przed datą dokumentu; `NO_RATE` przy PLN albo awarii NBP. */
async function resolveNbpRate(currency: Currency, documentDate: string): Promise<RateFields> {
  if (currency === "PLN") return NO_RATE;
  const nbp = await fetchNbpRateForDocument(getDb(), currency, documentDate);
  if (!nbp) return NO_RATE;
  return {
    exchangeRate: nbp.rate,
    exchangeRateDate: parseDateOnly(nbp.date),
    exchangeRateTable: nbp.tableNumber,
    exchangeRateSource: "NBP",
  };
}

function withPln(
  line: Omit<LineAmounts, "netAmountPln" | "vatAmountPln" | "grossAmountPln">,
  currency: Currency,
  rate: Prisma.Decimal | null,
): LineAmounts {
  if (currency === "PLN") {
    return { ...line, netAmountPln: line.netAmount, vatAmountPln: line.vatAmount, grossAmountPln: line.grossAmount };
  }
  if (!rate) return { ...line, netAmountPln: null, vatAmountPln: null, grossAmountPln: null };
  return { ...line, ...runMath(() => computePlnAmounts(line, rate)) };
}

function lineCreateData(organizationId: string, incomeId: string, line: LineAmounts, index: number) {
  return {
    id: uuidv7(),
    organizationId,
    incomeId,
    position: index + 1,
    description: line.description,
    netAmount: BigInt(line.netAmount),
    vatRate: VAT_RATE_TO_DB[line.vatRate],
    vatAmount: BigInt(line.vatAmount),
    grossAmount: BigInt(line.grossAmount),
    netAmountPln: toBigIntOrNull(line.netAmountPln),
    vatAmountPln: toBigIntOrNull(line.vatAmountPln),
    grossAmountPln: toBigIntOrNull(line.grossAmountPln),
  };
}

// ── Kursor listy (data dokumentu malejąco) ───────────────────────────────────

const CursorPayload = z.object({ documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), id: z.uuid() });

function encodeIncomeCursor(payload: z.infer<typeof CursorPayload>): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeIncomeCursor(cursor: string): z.infer<typeof CursorPayload> {
  try {
    const parsed = CursorPayload.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
    if (parsed.success) return parsed.data;
  } catch {
    // niżej wspólny błąd walidacji
  }
  throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawny kursor stronicowania", [
    { field: "cursor", message: "Niepoprawny kursor" },
  ]);
}

// ── Kategorie przychodów ─────────────────────────────────────────────────────

function toCategoryDto(row: {
  id: string;
  name: string;
  active: boolean;
  position: number;
  createdAt: Date;
  updatedAt: Date;
}): IncomeCategory {
  return {
    id: row.id,
    name: row.name,
    active: row.active,
    position: row.position,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listIncomeCategories(caller: Caller, searchParams: URLSearchParams): Promise<IncomeCategory[]> {
  const query = IncomeCategoriesQuery.parse(queryParamsToRecord(searchParams));
  const includeInactive = query.includeInactive === "true";
  if (includeInactive) {
    await assertOrganizationWidePermission(caller, KEYS["settings.manage"]);
  } else {
    assertProductAccess(await getPermissionSnapshot(caller));
  }
  return withUser(getDb(), caller, async (tx) => {
    // Operator w trybie wsparcia (ADR-0119) tylko czyta: domyślne kategorie założy pierwsza osoba z firmy
    if (!caller.readOnly) await ensureDefaultIncomeCategories(tx, caller.organizationId);
    const rows = await tx.incomeCategory.findMany({
      where: includeInactive ? undefined : { active: true },
      orderBy: [{ position: "asc" }, { name: "asc" }],
    });
    return rows.map(toCategoryDto);
  });
}

export async function createIncomeCategory(caller: Caller, raw: unknown): Promise<IncomeCategory> {
  await assertOrganizationWidePermission(caller, KEYS["settings.manage"]);
  const input = CreateIncomeCategoryInput.parse(raw);
  return withUser(getDb(), caller, async (tx) => {
    await ensureDefaultIncomeCategories(tx, caller.organizationId);
    let position = input.position;
    if (position === undefined) {
      const agg = await tx.incomeCategory.aggregate({ _max: { position: true } });
      position = Math.min(MAX_CATEGORY_POSITION, (agg._max.position ?? 0) + 10);
    }
    try {
      const created = await tx.incomeCategory.create({
        data: { id: uuidv7(), organizationId: caller.organizationId, name: input.name, position },
      });
      return toCategoryDto(created);
    } catch (error) {
      if (isPrismaErrorCode(error, "P2002"))
        throw new ApiFailure(409, "CONFLICT", "Kategoria o tej nazwie już istnieje");
      throw error;
    }
  });
}

export async function updateIncomeCategory(caller: Caller, categoryId: string, raw: unknown): Promise<IncomeCategory> {
  await assertOrganizationWidePermission(caller, KEYS["settings.manage"]);
  const input = UpdateIncomeCategoryInput.parse(raw);
  return withUser(getDb(), caller, async (tx) => {
    const existing = await tx.incomeCategory.findUnique({ where: { id: categoryId }, select: { id: true } });
    if (!existing) throw new ApiFailure(404, "NOT_FOUND", INCOME_CATEGORY_NOT_FOUND_MESSAGE);
    try {
      const updated = await tx.incomeCategory.update({
        where: { id: categoryId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
          ...(input.position !== undefined ? { position: input.position } : {}),
        },
      });
      return toCategoryDto(updated);
    } catch (error) {
      if (isPrismaErrorCode(error, "P2002"))
        throw new ApiFailure(409, "CONFLICT", "Kategoria o tej nazwie już istnieje");
      throw error;
    }
  });
}

export async function deleteIncomeCategory(caller: Caller, categoryId: string): Promise<void> {
  await assertOrganizationWidePermission(caller, KEYS["settings.manage"]);
  await withUser(getDb(), caller, async (tx) => {
    const existing = await tx.incomeCategory.findUnique({ where: { id: categoryId }, select: { id: true } });
    if (!existing) throw new ApiFailure(404, "NOT_FOUND", INCOME_CATEGORY_NOT_FOUND_MESSAGE);
    try {
      await tx.incomeCategory.delete({ where: { id: categoryId } });
    } catch (error) {
      if (isPrismaErrorCode(error, "P2003")) {
        throw new ApiFailure(
          409,
          "CATEGORY_IN_USE",
          "Kategoria jest używana przez przychody i nie można jej usunąć — możesz ją wyłączyć",
        );
      }
      throw error;
    }
  });
}

// ── Przychody ────────────────────────────────────────────────────────────────

export async function listIncomes(
  caller: Caller,
  searchParams: URLSearchParams,
): Promise<PaginatedResult<IncomeListItem>> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const readable = readableIncomeScope(snapshot);
  if (readable.type === "NONE") {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do przeglądania przychodów");
  }
  const query = IncomeListQuery.parse(queryParamsToRecord(searchParams));
  const cursor = query.cursor ? decodeIncomeCursor(query.cursor) : undefined;

  const and: Prisma.IncomeWhereInput[] = [];
  if (readable.type === "LIMITED") and.push({ unitId: { in: [...readable.unitIds] } });
  if (query.unitId) and.push({ unitId: { in: expandUnitSubtree(query.unitId, snapshot.units) } });
  if (query.categoryId) and.push({ categoryId: query.categoryId });
  if (query.month) {
    const range = monthDateRange(query.month);
    and.push({ documentDate: { gte: range.start, lt: range.end } });
  }
  if (cursor) {
    const date = parseDateOnly(cursor.documentDate);
    and.push({ OR: [{ documentDate: { lt: date } }, { documentDate: date, id: { lt: cursor.id } }] });
  }

  const rows = await withUser(getDb(), caller, (tx) =>
    tx.income.findMany({
      where: { AND: and },
      include: {
        category: { select: { name: true } },
        lines: { orderBy: { position: "asc" } },
        _count: { select: { documents: true } },
      },
      orderBy: [{ documentDate: "desc" }, { id: "desc" }],
      take: query.limit + 1,
    }),
  );

  const hasMore = rows.length > query.limit;
  const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
  const last = pageRows[pageRows.length - 1];
  const context = await loadViewContext(caller, snapshot);
  return {
    items: pageRows.map((row) => toIncomeListItem({ ...row, documentsCount: row._count.documents }, context).item),
    nextCursor:
      hasMore && last ? encodeIncomeCursor({ documentDate: formatDateOnly(last.documentDate)!, id: last.id }) : null,
  };
}

export async function getIncome(caller: Caller, incomeId: string): Promise<Income> {
  const { snapshot, row } = await resolveVisibleIncome(caller, incomeId);
  return toIncomeDto(row, await loadViewContext(caller, snapshot));
}

export async function createIncome(caller: Caller, raw: unknown): Promise<Income> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  if (scopeOf(snapshot, KEYS["entries.manage"]).type === "NONE") {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do wpisywania przychodów");
  }
  const input = CreateIncomeInput.parse(raw);
  assertUnitInOrganization(snapshot, input.unitId);
  assertCanManageUnit(snapshot, input.unitId);

  const customerTaxId = runMath(() => normalizeMerchantTaxId(input.customerTaxId));
  const baseLines = input.lines.map(buildLine);
  const rate = await resolveNbpRate(input.currency, input.documentDate);
  const lines = baseLines.map((line) => withPln(line, input.currency, rate.exchangeRate));

  const row = await withUser(getDb(), caller, async (tx) => {
    await ensureDefaultIncomeCategories(tx, caller.organizationId);
    await assertActiveIncomeCategory(tx, input.categoryId);
    if (input.projectId) await assertSelectableProject(tx, input.projectId);
    const incomeId = uuidv7();
    return tx.income.create({
      data: {
        id: incomeId,
        organizationId: caller.organizationId,
        unitId: input.unitId,
        categoryId: input.categoryId,
        projectId: input.projectId ?? null,
        customerName: input.customerName,
        customerTaxId,
        documentNumber: normalizeOptionalText(input.documentNumber),
        documentDate: parseDateOnly(input.documentDate),
        description: normalizeOptionalText(input.description),
        currency: input.currency,
        ...rate,
        createdByAccountId: caller.accountId,
        updatedByAccountId: caller.accountId,
        lines: {
          create: lines.map((line, index) => {
            const {
              organizationId: _org,
              incomeId: _income,
              ...data
            } = lineCreateData(caller.organizationId, incomeId, line, index);
            return data;
          }),
        },
      },
      include: INCOME_DETAIL_INCLUDE,
    });
  });
  return toIncomeDto(row, await loadViewContext(caller, snapshot));
}

export async function updateIncome(caller: Caller, incomeId: string, raw: unknown): Promise<Income> {
  const { snapshot, row } = await resolveVisibleIncome(caller, incomeId);
  assertCanManageUnit(snapshot, row.unitId);
  const input = UpdateIncomeInput.parse(raw);
  if (input.unitId !== undefined && input.unitId !== row.unitId) {
    assertUnitInOrganization(snapshot, input.unitId);
    assertCanManageUnit(snapshot, input.unitId);
  }

  const currentCurrency = row.currency as Currency;
  const currency = input.currency ?? currentCurrency;
  const documentDate = input.documentDate ?? formatDateOnly(row.documentDate)!;
  const rateChanges = currency !== currentCurrency || documentDate !== formatDateOnly(row.documentDate);
  const linesChange = input.lines !== undefined;

  let rate: RateFields | undefined;
  if (rateChanges) {
    rate = await resolveNbpRate(currency, documentDate);
  }
  const effectiveRate = rate ? rate.exchangeRate : row.exchangeRate;
  const lines =
    linesChange || rateChanges
      ? (input.lines?.map(buildLine) ?? row.lines.map(lineFromRow)).map((line) =>
          withPln(line, currency, effectiveRate),
        )
      : undefined;
  const customerTaxId =
    input.customerTaxId !== undefined ? runMath(() => normalizeMerchantTaxId(input.customerTaxId)) : undefined;

  const updated = await withUser(getDb(), caller, async (tx) => {
    if (input.categoryId !== undefined && input.categoryId !== row.categoryId) {
      await assertActiveIncomeCategory(tx, input.categoryId);
    }
    // Projekt zarchiwizowany w KivoTasks może zostać przy przychodzie, ale nie da się go wybrać na nowo
    if (input.projectId && input.projectId !== row.projectId) await assertSelectableProject(tx, input.projectId);
    const result = await tx.income.updateMany({
      where: { id: incomeId, updatedAt: row.updatedAt },
      data: {
        ...(input.unitId !== undefined ? { unitId: input.unitId } : {}),
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        ...(input.customerName !== undefined ? { customerName: input.customerName } : {}),
        ...(customerTaxId !== undefined ? { customerTaxId } : {}),
        ...(input.documentNumber !== undefined ? { documentNumber: normalizeOptionalText(input.documentNumber) } : {}),
        ...(input.documentDate !== undefined ? { documentDate: parseDateOnly(input.documentDate) } : {}),
        ...(input.description !== undefined ? { description: normalizeOptionalText(input.description) } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(rate ?? {}),
        updatedByAccountId: caller.accountId,
      },
    });
    if (result.count === 0) return null;
    if (lines) {
      await tx.incomeLine.deleteMany({ where: { incomeId } });
      await tx.incomeLine.createMany({
        data: lines.map((line, index) => lineCreateData(caller.organizationId, incomeId, line, index)),
      });
    }
    return tx.income.findUniqueOrThrow({ where: { id: incomeId }, include: INCOME_DETAIL_INCLUDE });
  });
  if (!updated)
    throw new ApiFailure(409, "CONFLICT", "Przychód zmienił się w trakcie edycji — odśwież i spróbuj ponownie");
  return toIncomeDto(updated, await loadViewContext(caller, snapshot));
}

export async function deleteIncome(caller: Caller, incomeId: string): Promise<void> {
  const { snapshot, row } = await resolveVisibleIncome(caller, incomeId);
  assertCanManageUnit(snapshot, row.unitId);
  const deleted = await withUser(getDb(), caller, (tx) => tx.income.deleteMany({ where: { id: incomeId } }));
  if (deleted.count === 0) throw new ApiFailure(404, "NOT_FOUND", INCOME_NOT_FOUND_MESSAGE);

  if (row.documents.length > 0) reportStorageChange(caller.organizationId);
  for (const doc of row.documents) await deleteObjectBestEffort(doc.storageKey, doc.id);
  const totals = sumLines(row.lines.map(lineFromRow));
  await recordAuditEntry({
    organizationId: caller.organizationId,
    action: "fynrafinance.income.deleted",
    resourceType: "income",
    resourceId: incomeId,
    actorAccountId: caller.accountId,
    metadata: {
      unitId: row.unitId,
      categoryId: row.categoryId,
      documentDate: formatDateOnly(row.documentDate),
      currency: row.currency,
      grossAmount: totals.grossAmount,
      grossAmountPln: totals.grossAmountPln,
    },
  });
}

export async function setIncomeExchangeRate(caller: Caller, incomeId: string, raw: unknown): Promise<Income> {
  const { snapshot, row } = await resolveVisibleIncome(caller, incomeId);
  assertCanManageUnit(snapshot, row.unitId);
  if (row.currency === "PLN") {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "rate", message: "Kurs waluty dotyczy wyłącznie przychodów w walucie obcej" },
    ]);
  }
  const input = SetExchangeRateInput.parse(raw);
  const rate = runMath(() => parseManualRate(input.rate));
  const lines = row.lines.map(lineFromRow).map((line) => withPln(line, row.currency as Currency, rate));

  const updated = await withUser(getDb(), caller, async (tx) => {
    const result = await tx.income.updateMany({
      where: { id: incomeId, updatedAt: row.updatedAt },
      data: {
        exchangeRate: rate,
        exchangeRateDate: parseDateOnly(input.date),
        exchangeRateTable: null,
        exchangeRateSource: "MANUAL",
        updatedByAccountId: caller.accountId,
      },
    });
    if (result.count === 0) return null;
    for (const [index, line] of lines.entries()) {
      await tx.incomeLine.update({
        where: { id: row.lines[index]!.id },
        data: {
          netAmountPln: toBigIntOrNull(line.netAmountPln),
          vatAmountPln: toBigIntOrNull(line.vatAmountPln),
          grossAmountPln: toBigIntOrNull(line.grossAmountPln),
        },
      });
    }
    return tx.income.findUniqueOrThrow({ where: { id: incomeId }, include: INCOME_DETAIL_INCLUDE });
  });
  if (!updated) throw new ApiFailure(409, "CONFLICT", "Przychód zmienił się w trakcie zapisywania kursu");
  return toIncomeDto(updated, await loadViewContext(caller, snapshot));
}

// ── Dokumenty przychodów ─────────────────────────────────────────────────────

export async function uploadIncomeDocument(
  caller: Caller,
  incomeId: string,
  request: NextRequest,
): Promise<IncomeDocument> {
  const { snapshot, row } = await resolveVisibleIncome(caller, incomeId);
  assertCanManageUnit(snapshot, row.unitId);
  const upload = await parseDocumentUpload(request);
  const allowance = await checkStorage(caller, upload.bytes.byteLength);

  const documentId = uuidv7();
  const storageKey = buildIncomeDocumentStorageKey({
    organizationId: caller.organizationId,
    incomeId,
    documentId,
  });
  await putObject(storageKey, upload.bytes, upload.contentType);
  try {
    const created = await withUser(getDb(), caller, async (tx) => {
      await claimStorage(tx, caller.organizationId, upload.bytes.byteLength, allowance);
      return tx.incomeDocument.create({
        data: {
          id: documentId,
          organizationId: caller.organizationId,
          incomeId,
          fileName: upload.fileName,
          contentType: upload.contentType,
          sizeBytes: upload.bytes.byteLength,
          sha256: upload.sha256,
          storageKey,
          uploadedByAccountId: caller.accountId,
        },
      });
    });
    reportStorageChange(caller.organizationId);
    return toDocumentDto(created);
  } catch (error) {
    await deleteObjectBestEffort(storageKey, documentId);
    if (isPrismaErrorCode(error, "P2003")) throw new ApiFailure(404, "NOT_FOUND", INCOME_NOT_FOUND_MESSAGE);
    throw error;
  }
}

export async function downloadIncomeDocument(
  caller: Caller,
  incomeId: string,
  documentId: string,
  request: NextRequest,
): Promise<Response> {
  const { row } = await resolveVisibleIncome(caller, incomeId);
  const doc = row.documents.find((entry) => entry.id === documentId);
  if (!doc) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono dokumentu");
  return streamDocumentDownload(doc, request);
}

export async function deleteIncomeDocument(caller: Caller, incomeId: string, documentId: string): Promise<void> {
  const { snapshot, row } = await resolveVisibleIncome(caller, incomeId);
  assertCanManageUnit(snapshot, row.unitId);
  const doc = row.documents.find((entry) => entry.id === documentId);
  if (!doc) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono dokumentu");
  const deleted = await withUser(getDb(), caller, (tx) =>
    tx.incomeDocument.deleteMany({ where: { id: documentId, incomeId } }),
  );
  if (deleted.count === 0) throw new ApiFailure(404, "NOT_FOUND", "Nie znaleziono dokumentu");
  reportStorageChange(caller.organizationId);
  await deleteObjectBestEffort(doc.storageKey, documentId);
}
