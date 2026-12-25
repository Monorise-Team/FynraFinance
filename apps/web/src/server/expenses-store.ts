import type {
  Currency,
  DocumentContentType,
  ExchangeRateSource,
  ExpenseCategory,
  ExpenseEventType,
  ExpenseSource,
  ExpenseStatus,
  PaginatedResult,
  ProjectRef,
  VatRate,
} from "@fynrafinance/contracts";
import type { Prisma } from "@fynrafinance/db";
import type { StorageAllowance } from "@monorise-team/sdk";
import type { Caller } from "./auth";
import type { ExpenseCursorPayload, ExpenseUnitScope } from "./expenses-access";

export interface ExpenseLineRecord {
  readonly id: string;
  readonly position: number;
  readonly description: string | null;
  readonly netAmount: number;
  readonly vatRate: VatRate;
  readonly vatAmount: number;
  readonly grossAmount: number;
  readonly netAmountPln: number | null;
  readonly vatAmountPln: number | null;
  readonly grossAmountPln: number | null;
}

export interface ExpenseDocumentRecord {
  readonly id: string;
  readonly expenseId: string;
  readonly fileName: string;
  readonly contentType: DocumentContentType;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly storageKey: string;
  readonly uploadedByAccountId: string | null;
  readonly createdAt: string;
}

export interface ExpenseEventRecord {
  readonly id: string;
  readonly actorAccountId: string | null;
  readonly type: ExpenseEventType;
  readonly note: string | null;
  readonly createdAt: string;
}

export interface ExpenseListRecord {
  readonly id: string;
  readonly source: ExpenseSource;
  readonly accountId: string | null;
  readonly employeeId: string | null;
  readonly unitId: string | null;
  readonly categoryId: string | null;
  readonly categoryName: string | null;
  readonly categoryActive: boolean | null;
  readonly merchantName: string | null;
  readonly merchantTaxId: string | null;
  readonly documentNumber: string | null;
  readonly documentDate: string | null;
  readonly ksefNumber: string | null;
  readonly correction: boolean;
  readonly possibleDuplicate: boolean;
  readonly description: string | null;
  readonly currency: Currency;
  readonly exchangeRate: string | null;
  readonly exchangeRateDate: string | null;
  readonly exchangeRateTable: string | null;
  readonly exchangeRateSource: ExchangeRateSource | null;
  readonly status: ExpenseStatus;
  readonly submittedAt: string | null;
  readonly decidedByAccountId: string | null;
  readonly decidedAt: string | null;
  readonly rejectionReason: string | null;
  readonly settledByAccountId: string | null;
  readonly settledAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lines: readonly ExpenseLineRecord[];
  readonly documentsCount: number;
}

/** Powiązany wydatek razem z polami, po których serwis sprawdza, czy osoba może go zobaczyć. */
export interface RelatedExpenseRecord {
  readonly id: string;
  readonly source: ExpenseSource;
  readonly accountId: string | null;
  readonly unitId: string | null;
  readonly status: ExpenseStatus;
  readonly documentNumber: string | null;
  readonly documentDate: string | null;
  readonly currency: Currency;
  readonly grossAmount: number | null;
}

export interface ExpenseDetailRecord extends ExpenseListRecord {
  /** Projekt z KivoTasks; kto może go zobaczyć, sprawdza serwis (ADR-0128). */
  readonly project: ProjectRef | null;
  readonly corrects: readonly RelatedExpenseRecord[];
  readonly corrections: readonly RelatedExpenseRecord[];
  readonly duplicates: readonly RelatedExpenseRecord[];
  readonly documents: readonly ExpenseDocumentRecord[];
  readonly events: readonly ExpenseEventRecord[];
}

export interface ListExpensesStoreParams {
  readonly scope: "mine" | "all";
  readonly readableScope: ExpenseUnitScope;
  /** Czy osoba uzupełnia faktury za Monorise, więc widzi je także przed złożeniem (ADR-0127). */
  readonly completesInvoices: boolean;
  /** Tylko faktury za Monorise do uzupełnienia. */
  readonly toComplete?: boolean;
  readonly status?: ExpenseStatus;
  readonly unitIds?: readonly string[];
  readonly categoryId?: string;
  readonly accountId?: string;
  readonly documentDateStart?: Date;
  readonly documentDateEnd?: Date;
  readonly limit: number;
  readonly cursor?: ExpenseCursorPayload;
}

export interface StoreLineInput {
  readonly description: string | null;
  readonly netAmount: number;
  readonly vatRate: VatRate;
  readonly vatAmount: number;
  readonly grossAmount: number;
  readonly netAmountPln: number | null;
  readonly vatAmountPln: number | null;
  readonly grossAmountPln: number | null;
}

export interface CreateExpenseStoreInput {
  readonly unitId: string | null;
  readonly categoryId: string | null;
  readonly merchantName: string | null;
  readonly merchantTaxId: string | null;
  readonly documentNumber: string | null;
  readonly documentDate: Date | null;
  readonly ksefNumber: string | null;
  readonly description: string | null;
  readonly currency: Currency;
  readonly line: StoreLineInput | null;
}

export interface UpdateExpenseStoreInput {
  readonly expectedStatus: "DRAFT" | "REJECTED";
  readonly unitId?: string | null;
  readonly categoryId?: string | null;
  readonly merchantName?: string | null;
  readonly merchantTaxId?: string | null;
  readonly documentNumber?: string | null;
  readonly documentDate?: Date | null;
  readonly ksefNumber?: string | null;
  readonly description?: string | null;
  readonly currency?: Currency;
  readonly clearExchangeRate: boolean;
  readonly linesReplacement?: readonly StoreLineInput[];
  readonly updateExistingLinesPln?: {
    readonly mode: "EQUAL_DOCUMENT" | "CLEAR";
  };
}

export interface SubmitExpenseStoreInput {
  readonly exchangeRate: Prisma.Decimal | null;
  readonly exchangeRateDate: Date | null;
  readonly exchangeRateTable: string | null;
  readonly exchangeRateSource: ExchangeRateSource | null;
  readonly linePlnUpdates: readonly {
    readonly lineId: string;
    readonly netAmountPln: number | null;
    readonly vatAmountPln: number | null;
    readonly grossAmountPln: number | null;
  }[];
}

export interface UpdateExchangeRateStoreInput {
  readonly expectedStatus: "SUBMITTED" | "APPROVED";
  readonly exchangeRate: Prisma.Decimal;
  readonly exchangeRateDate: Date;
  readonly note: string;
  readonly linePlnUpdates: readonly {
    readonly lineId: string;
    readonly netAmountPln: number;
    readonly vatAmountPln: number;
    readonly grossAmountPln: number;
  }[];
}

export interface CreateExpenseDocumentStoreInput {
  readonly id: string;
  readonly fileName: string;
  readonly contentType: DocumentContentType;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly storageKey: string;
  /** Przydział miejsca z Core (ADR-0121); `null`, gdy Core nie odpowiada i dokument jest przyjmowany bez limitu. */
  readonly allowance: StorageAllowance | null;
}

export interface ExpensesStore {
  listCategories(caller: Caller, options: { readonly includeInactive: boolean }): Promise<ExpenseCategory[]>;
  createCategory(
    caller: Caller,
    input: { readonly name: string; readonly position?: number; readonly laborCost?: boolean },
  ): Promise<ExpenseCategory>;
  updateCategory(
    caller: Caller,
    categoryId: string,
    input: {
      readonly name?: string;
      readonly active?: boolean;
      readonly position?: number;
      readonly laborCost?: boolean;
    },
  ): Promise<ExpenseCategory | null>;
  deleteCategory(caller: Caller, categoryId: string): Promise<boolean>;

  listExpenses(caller: Caller, params: ListExpensesStoreParams): Promise<PaginatedResult<ExpenseListRecord>>;
  /** Faktury za Monorise w stanie szkicu bez jednostki albo kategorii, od najstarszej. */
  listIncompleteInvoices(caller: Caller): Promise<ExpenseDetailRecord[]>;
  findExpenseById(caller: Caller, expenseId: string): Promise<ExpenseDetailRecord | null>;
  createExpense(caller: Caller, input: CreateExpenseStoreInput): Promise<ExpenseDetailRecord>;
  updateExpense(caller: Caller, expenseId: string, input: UpdateExpenseStoreInput): Promise<ExpenseDetailRecord | null>;
  submitExpense(caller: Caller, expenseId: string, input: SubmitExpenseStoreInput): Promise<ExpenseDetailRecord | null>;
  withdrawExpense(caller: Caller, expenseId: string): Promise<ExpenseDetailRecord | null>;
  approveExpense(caller: Caller, expenseId: string): Promise<ExpenseDetailRecord | null>;
  rejectExpense(caller: Caller, expenseId: string, reason: string): Promise<ExpenseDetailRecord | null>;
  settleExpense(caller: Caller, expenseId: string, isForeign: boolean): Promise<ExpenseDetailRecord | null>;
  updateExchangeRate(
    caller: Caller,
    expenseId: string,
    input: UpdateExchangeRateStoreInput,
  ): Promise<ExpenseDetailRecord | null>;
  /** Projekt złożonego wydatku; `null`, gdy w międzyczasie zmienił się jego stan albo jednostka. */
  setExpenseProject(
    caller: Caller,
    expense: Pick<ExpenseDetailRecord, "id" | "unitId" | "status">,
    projectId: string | null,
  ): Promise<ExpenseDetailRecord | null>;
  deleteDraftExpense(caller: Caller, expenseId: string): Promise<boolean>;

  createExpenseDocument(
    caller: Caller,
    expenseId: string,
    input: CreateExpenseDocumentStoreInput,
  ): Promise<ExpenseDocumentRecord>;
  deleteExpenseDocument(
    caller: Caller,
    expenseId: string,
    documentId: string,
  ): Promise<{ readonly storageKey: string } | null>;
}
