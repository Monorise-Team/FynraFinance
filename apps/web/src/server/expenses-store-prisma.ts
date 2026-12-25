import "server-only";
import type {
  Currency,
  DocumentContentType,
  ExchangeRateSource,
  ExpenseCategory,
  ExpenseEventType,
  PaginatedResult,
} from "@fynrafinance/contracts";
import { ensureDefaultExpenseCategories, Prisma, uuidv7, withUser, type Tx } from "@fynrafinance/db";
import { ApiFailure } from "./api";
import { getDb } from "./db";
import { DB_TO_VAT_RATE, formatDateOnly, VAT_RATE_TO_DB } from "./expense-math";
import { findPossibleDuplicates, loadRelatedExpenses } from "./expense-relations";
import { encodeExpenseCursor } from "./expenses-access";
import type { Caller } from "./auth";
import type {
  CreateExpenseDocumentStoreInput,
  CreateExpenseStoreInput,
  ExpenseDetailRecord,
  ExpenseDocumentRecord,
  ExpenseEventRecord,
  ExpenseLineRecord,
  ExpenseListRecord,
  ExpensesStore,
  ListExpensesStoreParams,
  SubmitExpenseStoreInput,
  UpdateExchangeRateStoreInput,
  UpdateExpenseStoreInput,
} from "./expenses-store";
import { assertSelectableProject, PROJECT_SELECT, toProjectRef } from "./projects-service";
import { claimStorage } from "./storage-limit";

const MAX_CATEGORY_POSITION = 10_000;

function isPrismaErrorCode(error: unknown, code: string): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

function toCategoryDto(row: {
  id: string;
  name: string;
  active: boolean;
  position: number;
  laborCost: boolean;
  createdAt: Date;
  updatedAt: Date;
}): ExpenseCategory {
  return {
    id: row.id,
    name: row.name,
    active: row.active,
    position: row.position,
    laborCost: row.laborCost,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toLineRecord(row: {
  id: string;
  position: number;
  description: string | null;
  netAmount: bigint;
  vatRate: keyof typeof DB_TO_VAT_RATE;
  vatAmount: bigint;
  grossAmount: bigint;
  netAmountPln: bigint | null;
  vatAmountPln: bigint | null;
  grossAmountPln: bigint | null;
}): ExpenseLineRecord {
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

function toDocumentRecord(row: {
  id: string;
  expenseId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  storageKey: string;
  uploadedByAccountId: string | null;
  createdAt: Date;
}): ExpenseDocumentRecord {
  return {
    id: row.id,
    expenseId: row.expenseId,
    fileName: row.fileName,
    contentType: row.contentType as DocumentContentType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    storageKey: row.storageKey,
    uploadedByAccountId: row.uploadedByAccountId,
    createdAt: row.createdAt.toISOString(),
  };
}

function toEventRecord(row: {
  id: string;
  actorAccountId: string | null;
  type: ExpenseEventType;
  note: string | null;
  createdAt: Date;
}): ExpenseEventRecord {
  return {
    id: row.id,
    actorAccountId: row.actorAccountId,
    type: row.type,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
  };
}

const EXPENSE_DETAIL_INCLUDE = {
  category: { select: { name: true, active: true } },
  project: { select: PROJECT_SELECT },
  lines: { orderBy: { position: "asc" } },
  documents: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
  events: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
} satisfies Prisma.ExpenseInclude;

type ExpenseDetailRow = Prisma.ExpenseGetPayload<{ include: typeof EXPENSE_DETAIL_INCLUDE }>;
type ExpenseListRow = Omit<ExpenseDetailRow, "project" | "documents" | "events">;

function toExpenseListRecord(
  row: ExpenseListRow,
  documentsCount: number,
  possibleDuplicate: boolean,
): ExpenseListRecord {
  return {
    id: row.id,
    source: row.source,
    accountId: row.accountId,
    employeeId: row.employeeId,
    unitId: row.unitId,
    categoryId: row.categoryId,
    categoryName: row.category?.name ?? null,
    categoryActive: row.category?.active ?? null,
    merchantName: row.merchantName,
    merchantTaxId: row.merchantTaxId,
    documentNumber: row.documentNumber,
    documentDate: formatDateOnly(row.documentDate),
    ksefNumber: row.ksefNumber,
    correction: row.correction,
    possibleDuplicate,
    description: row.description,
    currency: row.currency as Currency,
    exchangeRate: row.exchangeRate ? row.exchangeRate.toString() : null,
    exchangeRateDate: formatDateOnly(row.exchangeRateDate),
    exchangeRateTable: row.exchangeRateTable,
    exchangeRateSource: row.exchangeRateSource as ExchangeRateSource | null,
    status: row.status,
    submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
    decidedByAccountId: row.decidedByAccountId,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    rejectionReason: row.rejectionReason,
    settledByAccountId: row.settledByAccountId,
    settledAt: row.settledAt ? row.settledAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lines: row.lines.map(toLineRecord),
    documentsCount,
  };
}

async function toExpenseDetailRecord(tx: Tx, row: ExpenseDetailRow): Promise<ExpenseDetailRecord> {
  const related = await loadRelatedExpenses(tx, row);
  return {
    ...toExpenseListRecord(row, row.documents.length, related.duplicates.length > 0),
    ...related,
    project: toProjectRef(row.project),
    documents: row.documents.map(toDocumentRecord),
    events: row.events.map(toEventRecord),
  };
}

async function fetchExpenseDetailOrThrow(tx: Tx, expenseId: string): Promise<ExpenseDetailRecord> {
  const row = await tx.expense.findUniqueOrThrow({
    where: { id: expenseId },
    include: EXPENSE_DETAIL_INCLUDE,
  });
  return toExpenseDetailRecord(tx, row);
}

/**
 * Wydatki, które osoba prowadzi: własne i faktury za Monorise. Czy może prowadzić faktury za Monorise, sprawdza
 * serwis (`isExpenseKeeper`), a danych z faktury i tak nie pozwala zmienić baza.
 */
function keptBy(caller: Caller): Prisma.ExpenseWhereInput {
  return { OR: [{ accountId: caller.accountId }, { source: "MONORISE" }] };
}

/** Nie własny wydatek osoby: cudzy albo faktura za Monorise, która nie ma autora. */
function notOwnedBy(caller: Caller): Prisma.ExpenseWhereInput {
  return { OR: [{ accountId: null }, { accountId: { not: caller.accountId } }] };
}

function ksefNumberTaken(): ApiFailure {
  const message = "W firmie jest już wydatek z tym numerem KSeF";
  return new ApiFailure(409, "CONFLICT", message, [{ field: "ksefNumber", message }]);
}

/** Szkic z zajętym numerem i tak nie dałoby się złożyć (indeks w bazie), więc mówimy o tym od razu przy zapisie. */
async function assertKsefNumberFree(tx: Tx, ksefNumber: string, expenseId?: string): Promise<void> {
  const taken = await tx.expense.findFirst({
    where: {
      ksefNumber,
      ...(expenseId ? { id: { not: expenseId } } : {}),
      OR: [{ source: "MONORISE" }, { status: { notIn: ["DRAFT", "REJECTED"] } }],
    },
    select: { id: true },
  });
  if (taken) throw ksefNumberTaken();
}

async function assertActiveCategory(tx: Tx, categoryId: string): Promise<void> {
  const category = await tx.expenseCategory.findFirst({
    where: { id: categoryId, active: true },
    select: { id: true },
  });
  if (!category) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "categoryId", message: "Wybrana kategoria nie istnieje lub jest nieaktywna" },
    ]);
  }
}

export const prismaExpensesStore: ExpensesStore = {
  async listCategories(caller, { includeInactive }) {
    return withUser(getDb(), caller, async (tx) => {
      // Operator w trybie wsparcia (ADR-0119) tylko czyta: domyślne kategorie założy pierwsza osoba z firmy
      if (!caller.readOnly) await ensureDefaultExpenseCategories(tx, caller.organizationId);
      const rows = await tx.expenseCategory.findMany({
        where: includeInactive ? undefined : { active: true },
        orderBy: [{ position: "asc" }, { name: "asc" }],
      });
      return rows.map(toCategoryDto);
    });
  },

  async createCategory(caller, input) {
    return withUser(getDb(), caller, async (tx) => {
      let position = input.position;
      if (position === undefined) {
        const agg = await tx.expenseCategory.aggregate({ _max: { position: true } });
        position = Math.min(MAX_CATEGORY_POSITION, (agg._max.position ?? 0) + 10);
      }
      try {
        const created = await tx.expenseCategory.create({
          data: {
            id: uuidv7(),
            organizationId: caller.organizationId,
            name: input.name,
            position,
            ...(input.laborCost !== undefined ? { laborCost: input.laborCost } : {}),
          },
        });
        return toCategoryDto(created);
      } catch (error) {
        if (isPrismaErrorCode(error, "P2002")) {
          throw new ApiFailure(409, "CONFLICT", "Kategoria o tej nazwie już istnieje");
        }
        throw error;
      }
    });
  },

  async updateCategory(caller, categoryId, input) {
    return withUser(getDb(), caller, async (tx) => {
      const existing = await tx.expenseCategory.findUnique({ where: { id: categoryId }, select: { id: true } });
      if (!existing) return null;
      try {
        const updated = await tx.expenseCategory.update({
          where: { id: categoryId },
          data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.active !== undefined ? { active: input.active } : {}),
            ...(input.position !== undefined ? { position: input.position } : {}),
            ...(input.laborCost !== undefined ? { laborCost: input.laborCost } : {}),
          },
        });
        return toCategoryDto(updated);
      } catch (error) {
        if (isPrismaErrorCode(error, "P2002")) {
          throw new ApiFailure(409, "CONFLICT", "Kategoria o tej nazwie już istnieje");
        }
        throw error;
      }
    });
  },

  async deleteCategory(caller, categoryId) {
    return withUser(getDb(), caller, async (tx) => {
      const existing = await tx.expenseCategory.findUnique({ where: { id: categoryId }, select: { id: true } });
      if (!existing) return false;
      try {
        await tx.expenseCategory.delete({ where: { id: categoryId } });
        return true;
      } catch (error) {
        if (isPrismaErrorCode(error, "P2003")) {
          throw new ApiFailure(
            409,
            "CATEGORY_IN_USE",
            "Kategoria jest używana przez wydatki albo budżety i nie można jej usunąć — możesz ją wyłączyć",
          );
        }
        throw error;
      }
    });
  },

  async listExpenses(caller, params: ListExpensesStoreParams): Promise<PaginatedResult<ExpenseListRecord>> {
    return withUser(getDb(), caller, async (tx) => {
      const andClauses: Prisma.ExpenseWhereInput[] = [];

      if (params.scope === "mine") {
        andClauses.push({ accountId: caller.accountId });
      } else {
        const visible: Prisma.ExpenseWhereInput[] = [{ accountId: caller.accountId }];
        if (params.completesInvoices) visible.push({ source: "MONORISE" });
        if (params.readableScope.type === "ORGANIZATION") {
          visible.push({ status: { not: "DRAFT" } });
        } else if (params.readableScope.type === "LIMITED") {
          visible.push({ status: { not: "DRAFT" }, unitId: { in: [...params.readableScope.unitIds] } });
        }
        andClauses.push({ OR: visible });
      }

      if (params.toComplete) {
        andClauses.push({ source: "MONORISE", status: { in: ["DRAFT", "REJECTED"] } });
      }

      if (params.status) {
        andClauses.push({ status: params.status });
      }
      if (params.unitIds && params.unitIds.length > 0) {
        andClauses.push({ unitId: { in: [...params.unitIds] } });
      }
      if (params.categoryId) {
        andClauses.push({ categoryId: params.categoryId });
      }
      if (params.accountId) {
        andClauses.push({ accountId: params.accountId });
      }
      if (params.documentDateStart && params.documentDateEnd) {
        andClauses.push({
          documentDate: {
            gte: params.documentDateStart,
            lt: params.documentDateEnd,
          },
        });
      }
      if (params.cursor) {
        const cursorCreatedAt = new Date(params.cursor.createdAt);
        andClauses.push({
          OR: [{ createdAt: { lt: cursorCreatedAt } }, { createdAt: cursorCreatedAt, id: { lt: params.cursor.id } }],
        });
      }

      const rows = await tx.expense.findMany({
        where: { AND: andClauses },
        include: {
          category: { select: { name: true, active: true } },
          lines: { orderBy: { position: "asc" } },
          _count: { select: { documents: true } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: params.limit + 1,
      });

      const hasMore = rows.length > params.limit;
      const pageRows = hasMore ? rows.slice(0, params.limit) : rows;
      const last = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && last ? encodeExpenseCursor({ createdAt: last.createdAt.toISOString(), id: last.id }) : null;

      const duplicates = await findPossibleDuplicates(
        tx,
        caller.organizationId,
        pageRows.map((row) => row.id),
      );
      return {
        items: pageRows.map((row) => toExpenseListRecord(row, row._count.documents, duplicates.has(row.id))),
        nextCursor,
      };
    });
  },

  async findExpenseById(caller, expenseId) {
    return withUser(getDb(), caller, async (tx) => {
      const row = await tx.expense.findUnique({
        where: { id: expenseId },
        include: EXPENSE_DETAIL_INCLUDE,
      });
      return row ? toExpenseDetailRecord(tx, row) : null;
    });
  },

  async listIncompleteInvoices(caller) {
    return withUser(getDb(), caller, async (tx) => {
      const rows = await tx.expense.findMany({
        where: { source: "MONORISE", status: "DRAFT", OR: [{ unitId: null }, { categoryId: null }] },
        include: EXPENSE_DETAIL_INCLUDE,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      const records: ExpenseDetailRecord[] = [];
      for (const row of rows) records.push(await toExpenseDetailRecord(tx, row));
      return records;
    });
  },

  async createExpense(caller, input: CreateExpenseStoreInput) {
    return withUser(getDb(), caller, async (tx) => {
      if (input.categoryId) {
        await assertActiveCategory(tx, input.categoryId);
      }
      if (input.ksefNumber) await assertKsefNumberFree(tx, input.ksefNumber);
      const expenseId = uuidv7();
      const created = await tx.expense.create({
        data: {
          id: expenseId,
          organizationId: caller.organizationId,
          accountId: caller.accountId,
          employeeId: caller.employeeId || null,
          unitId: input.unitId,
          categoryId: input.categoryId,
          merchantName: input.merchantName,
          merchantTaxId: input.merchantTaxId,
          documentNumber: input.documentNumber,
          documentDate: input.documentDate,
          ksefNumber: input.ksefNumber,
          description: input.description,
          currency: input.currency,
          status: "DRAFT",
          ...(input.line
            ? {
                lines: {
                  create: {
                    id: uuidv7(),
                    position: 1,
                    description: input.line.description,
                    netAmount: BigInt(input.line.netAmount),
                    vatRate: VAT_RATE_TO_DB[input.line.vatRate],
                    vatAmount: BigInt(input.line.vatAmount),
                    grossAmount: BigInt(input.line.grossAmount),
                    netAmountPln: input.line.netAmountPln === null ? null : BigInt(input.line.netAmountPln),
                    vatAmountPln: input.line.vatAmountPln === null ? null : BigInt(input.line.vatAmountPln),
                    grossAmountPln: input.line.grossAmountPln === null ? null : BigInt(input.line.grossAmountPln),
                  },
                },
              }
            : {}),
          events: {
            create: {
              id: uuidv7(),
              actorAccountId: caller.accountId,
              type: "CREATED",
            },
          },
        },
        include: EXPENSE_DETAIL_INCLUDE,
      });
      return toExpenseDetailRecord(tx, created);
    });
  },

  async updateExpense(caller, expenseId, input: UpdateExpenseStoreInput) {
    return withUser(getDb(), caller, async (tx) => {
      if (input.categoryId) {
        await assertActiveCategory(tx, input.categoryId);
      }
      if (input.ksefNumber) await assertKsefNumberFree(tx, input.ksefNumber, expenseId);

      const data: Prisma.ExpenseUpdateManyMutationInput = {
        ...(input.unitId !== undefined ? { unitId: input.unitId } : {}),
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        ...(input.merchantName !== undefined ? { merchantName: input.merchantName } : {}),
        ...(input.merchantTaxId !== undefined ? { merchantTaxId: input.merchantTaxId } : {}),
        ...(input.documentNumber !== undefined ? { documentNumber: input.documentNumber } : {}),
        ...(input.documentDate !== undefined ? { documentDate: input.documentDate } : {}),
        ...(input.ksefNumber !== undefined ? { ksefNumber: input.ksefNumber } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.clearExchangeRate
          ? {
              exchangeRate: null,
              exchangeRateDate: null,
              exchangeRateTable: null,
              exchangeRateSource: null,
            }
          : {}),
        ...(input.expectedStatus === "REJECTED"
          ? {
              status: "DRAFT",
              submittedAt: null,
              decidedByAccountId: null,
              decidedAt: null,
              rejectionReason: null,
            }
          : {}),
      };

      const updated = await tx.expense.updateMany({
        where: {
          id: expenseId,
          status: input.expectedStatus,
          ...keptBy(caller),
        },
        data,
      });

      if (updated.count === 0) {
        return null;
      }

      if (input.linesReplacement !== undefined) {
        await tx.expenseLine.deleteMany({ where: { expenseId } });
        if (input.linesReplacement.length > 0) {
          await tx.expenseLine.createMany({
            data: input.linesReplacement.map((line, index) => ({
              id: uuidv7(),
              organizationId: caller.organizationId,
              expenseId,
              position: index + 1,
              description: line.description,
              netAmount: BigInt(line.netAmount),
              vatRate: VAT_RATE_TO_DB[line.vatRate],
              vatAmount: BigInt(line.vatAmount),
              grossAmount: BigInt(line.grossAmount),
              netAmountPln: line.netAmountPln === null ? null : BigInt(line.netAmountPln),
              vatAmountPln: line.vatAmountPln === null ? null : BigInt(line.vatAmountPln),
              grossAmountPln: line.grossAmountPln === null ? null : BigInt(line.grossAmountPln),
            })),
          });
        }
      } else if (input.updateExistingLinesPln) {
        if (input.updateExistingLinesPln.mode === "CLEAR") {
          await tx.expenseLine.updateMany({
            where: { expenseId },
            data: {
              netAmountPln: null,
              vatAmountPln: null,
              grossAmountPln: null,
            },
          });
        } else {
          const existingLines = await tx.expenseLine.findMany({ where: { expenseId } });
          for (const line of existingLines) {
            await tx.expenseLine.update({
              where: { id: line.id },
              data: {
                netAmountPln: line.netAmount,
                vatAmountPln: line.vatAmount,
                grossAmountPln: line.grossAmount,
              },
            });
          }
        }
      }

      return fetchExpenseDetailOrThrow(tx, expenseId);
    });
  },

  async submitExpense(caller, expenseId, input: SubmitExpenseStoreInput) {
    return withUser(getDb(), caller, async (tx) => {
      const updated = await tx.expense
        .updateMany({
          where: {
            id: expenseId,
            status: "DRAFT",
            ...keptBy(caller),
          },
          data: {
            status: "SUBMITTED",
            submittedAt: new Date(),
            exchangeRate: input.exchangeRate,
            exchangeRateDate: input.exchangeRateDate,
            exchangeRateTable: input.exchangeRateTable,
            exchangeRateSource: input.exchangeRateSource,
          },
        })
        .catch((error: unknown) => {
          // Numer KSeF złożonego wydatku jest w firmie tylko raz (indeks w bazie)
          throw isPrismaErrorCode(error, "P2002") ? ksefNumberTaken() : error;
        });
      if (updated.count === 0) return null;

      for (const lineUpdate of input.linePlnUpdates) {
        await tx.expenseLine.update({
          where: { id: lineUpdate.lineId },
          data: {
            netAmountPln: lineUpdate.netAmountPln === null ? null : BigInt(lineUpdate.netAmountPln),
            vatAmountPln: lineUpdate.vatAmountPln === null ? null : BigInt(lineUpdate.vatAmountPln),
            grossAmountPln: lineUpdate.grossAmountPln === null ? null : BigInt(lineUpdate.grossAmountPln),
          },
        });
      }

      await tx.expenseEvent.create({
        data: {
          id: uuidv7(),
          organizationId: caller.organizationId,
          expenseId,
          actorAccountId: caller.accountId,
          type: "SUBMITTED",
        },
      });

      return fetchExpenseDetailOrThrow(tx, expenseId);
    });
  },

  async withdrawExpense(caller, expenseId) {
    return withUser(getDb(), caller, async (tx) => {
      const updated = await tx.expense.updateMany({
        where: {
          id: expenseId,
          status: "SUBMITTED",
          ...keptBy(caller),
        },
        data: {
          status: "DRAFT",
          submittedAt: null,
        },
      });
      if (updated.count === 0) return null;

      await tx.expenseEvent.create({
        data: {
          id: uuidv7(),
          organizationId: caller.organizationId,
          expenseId,
          actorAccountId: caller.accountId,
          type: "WITHDRAWN",
        },
      });

      return fetchExpenseDetailOrThrow(tx, expenseId);
    });
  },

  async approveExpense(caller, expenseId) {
    return withUser(getDb(), caller, async (tx) => {
      const updated = await tx.expense.updateMany({
        where: {
          id: expenseId,
          status: "SUBMITTED",
          ...notOwnedBy(caller),
        },
        data: {
          status: "APPROVED",
          decidedByAccountId: caller.accountId,
          decidedAt: new Date(),
          rejectionReason: null,
        },
      });
      if (updated.count === 0) return null;

      await tx.expenseEvent.create({
        data: {
          id: uuidv7(),
          organizationId: caller.organizationId,
          expenseId,
          actorAccountId: caller.accountId,
          type: "APPROVED",
        },
      });

      return fetchExpenseDetailOrThrow(tx, expenseId);
    });
  },

  async rejectExpense(caller, expenseId, reason) {
    return withUser(getDb(), caller, async (tx) => {
      const updated = await tx.expense.updateMany({
        where: {
          id: expenseId,
          status: "SUBMITTED",
          ...notOwnedBy(caller),
        },
        data: {
          status: "REJECTED",
          decidedByAccountId: caller.accountId,
          decidedAt: new Date(),
          rejectionReason: reason,
        },
      });
      if (updated.count === 0) return null;

      await tx.expenseEvent.create({
        data: {
          id: uuidv7(),
          organizationId: caller.organizationId,
          expenseId,
          actorAccountId: caller.accountId,
          type: "REJECTED",
          note: reason,
        },
      });

      return fetchExpenseDetailOrThrow(tx, expenseId);
    });
  },

  async settleExpense(caller, expenseId, isForeign) {
    return withUser(getDb(), caller, async (tx) => {
      const updated = await tx.expense.updateMany({
        where: {
          id: expenseId,
          status: "APPROVED",
          ...(isForeign ? { exchangeRate: { not: null } } : {}),
        },
        data: {
          status: "SETTLED",
          settledByAccountId: caller.accountId,
          settledAt: new Date(),
        },
      });
      if (updated.count === 0) return null;

      await tx.expenseEvent.create({
        data: {
          id: uuidv7(),
          organizationId: caller.organizationId,
          expenseId,
          actorAccountId: caller.accountId,
          type: "SETTLED",
        },
      });

      return fetchExpenseDetailOrThrow(tx, expenseId);
    });
  },

  async updateExchangeRate(caller, expenseId, input: UpdateExchangeRateStoreInput) {
    return withUser(getDb(), caller, async (tx) => {
      const updated = await tx.expense.updateMany({
        where: {
          id: expenseId,
          status: input.expectedStatus,
        },
        data: {
          exchangeRate: input.exchangeRate,
          exchangeRateDate: input.exchangeRateDate,
          exchangeRateTable: null,
          exchangeRateSource: "MANUAL",
        },
      });
      if (updated.count === 0) return null;

      for (const lineUpdate of input.linePlnUpdates) {
        await tx.expenseLine.update({
          where: { id: lineUpdate.lineId },
          data: {
            netAmountPln: BigInt(lineUpdate.netAmountPln),
            vatAmountPln: BigInt(lineUpdate.vatAmountPln),
            grossAmountPln: BigInt(lineUpdate.grossAmountPln),
          },
        });
      }

      await tx.expenseEvent.create({
        data: {
          id: uuidv7(),
          organizationId: caller.organizationId,
          expenseId,
          actorAccountId: caller.accountId,
          type: "RATE_CHANGED",
          note: input.note,
        },
      });

      return fetchExpenseDetailOrThrow(tx, expenseId);
    });
  },

  async setExpenseProject(caller, expense, projectId) {
    return withUser(getDb(), caller, async (tx) => {
      if (projectId) await assertSelectableProject(tx, projectId);
      const updated = await tx.expense.updateMany({
        where: { id: expense.id, unitId: expense.unitId, status: expense.status },
        data: { projectId },
      });
      return updated.count === 0 ? null : fetchExpenseDetailOrThrow(tx, expense.id);
    });
  },

  async deleteDraftExpense(caller, expenseId) {
    return withUser(getDb(), caller, async (tx) => {
      const deleted = await tx.expense.deleteMany({
        where: {
          id: expenseId,
          status: "DRAFT",
          accountId: caller.accountId,
        },
      });
      return deleted.count > 0;
    });
  },

  async createExpenseDocument(caller, expenseId, input: CreateExpenseDocumentStoreInput) {
    return withUser(getDb(), caller, async (tx) => {
      const expense = await tx.expense.findUnique({
        where: { id: expenseId },
        select: { accountId: true, status: true },
      });
      if (!expense || expense.accountId !== caller.accountId) {
        throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do dodania dokumentu");
      }
      if (expense.status !== "DRAFT" && expense.status !== "REJECTED") {
        throw new ApiFailure(409, "CONFLICT", "Dokumenty można dodawać wyłącznie do szkicu lub odrzuconego wydatku");
      }

      await claimStorage(tx, caller.organizationId, input.sizeBytes, input.allowance);
      const created = await tx.expenseDocument.create({
        data: {
          id: input.id,
          organizationId: caller.organizationId,
          expenseId,
          fileName: input.fileName,
          contentType: input.contentType,
          sizeBytes: input.sizeBytes,
          sha256: input.sha256,
          storageKey: input.storageKey,
          uploadedByAccountId: caller.accountId,
        },
      });
      return toDocumentRecord(created);
    });
  },

  async deleteExpenseDocument(caller, expenseId, documentId) {
    return withUser(getDb(), caller, async (tx) => {
      const expense = await tx.expense.findUnique({
        where: { id: expenseId },
        select: { accountId: true, status: true },
      });
      if (!expense || expense.accountId !== caller.accountId) {
        throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do usunięcia dokumentu");
      }
      if (expense.status !== "DRAFT" && expense.status !== "REJECTED") {
        throw new ApiFailure(409, "CONFLICT", "Dokumenty można usuwać wyłącznie ze szkicu lub odrzuconego wydatku");
      }

      const existing = await tx.expenseDocument.findFirst({
        where: { id: documentId, expenseId },
        select: { id: true, storageKey: true },
      });
      if (!existing) {
        return null;
      }

      await tx.expenseDocument.delete({ where: { id: existing.id } });
      return { storageKey: existing.storageKey };
    });
  },
};
