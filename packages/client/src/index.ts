/**
 * Typowany klient API FynraFinance dla przeglądarki (sesja BFF w ciasteczku HttpOnly, ADR-0050)
 * oraz wywołań z tokenem Bearer (`getToken`).
 */
import {
  API_PREFIX,
  type ApiErrorBody,
  type ApiResponse,
  type Budget,
  type BudgetDetail,
  type BudgetList,
  type BudgetListQuery,
  type CompanySettings,
  type CreateBudgetInput,
  type CreateExpenseCategoryInput,
  type CreateExpenseInput,
  type CreateIncomeCategoryInput,
  type CreateIncomeInput,
  type ErrorCode,
  type Expense,
  type ExpenseBudgetImpactList,
  type ExpenseCategoriesQuery,
  type ExpenseCategory,
  type ExpenseCategoriesList,
  type ExpenseDocument,
  type ExpenseListItem,
  type ExpenseListQuery,
  type InboxItem,
  type InboxListQuery,
  type InboxSummary,
  type Income,
  type IncomeCategoriesList,
  type IncomeCategoriesQuery,
  type IncomeCategory,
  type IncomeDocument,
  type IncomeListItem,
  type IncomeListQuery,
  type LaborCostReport,
  type Me,
  type PaginatedResult,
  type ProjectList,
  type AccountingExportQuery,
  type RejectExpenseInput,
  type ReportSummary,
  type ReportSummaryQuery,
  type SetExchangeRateInput,
  type SetExpenseProjectInput,
  type UnitsDirectory,
  type UpdateBudgetInput,
  type UpdateCompanySettingsInput,
  type UpdateExpenseCategoryInput,
  type UpdateExpenseInput,
  type UpdateInboxItemInput,
  type UpdateIncomeCategoryInput,
  type UpdateIncomeInput,
} from "@fynrafinance/contracts";

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: ApiErrorBody["details"];

  constructor(status: number, body: ApiErrorBody) {
    super(body.message);
    this.name = "ApiError";
    this.code = body.code;
    this.status = status;
    this.details = body.details;
  }
}

export interface ClientOptions {
  /** Adres serwera, np. `https://fynra.monorise.studio`; pusty w przeglądarce (ten sam adres). */
  baseUrl?: string;
  /** Opcjonalny token Bearer; przeglądarka go nie używa (korzysta z ciasteczka sesji BFF). */
  getToken?: () => string | null | Promise<string | null>;
  fetch?: typeof fetch;
}

export type FynraFinanceClient = ReturnType<typeof createClient>;

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment);
}

/** Zwraca względny lub pełny adres pobierania dokumentu wydatku. */
export function expenseDocumentUrl(expenseId: string, documentId: string, baseUrl = ""): string {
  return `${baseUrl}${API_PREFIX}/expenses/${encodeSegment(expenseId)}/documents/${encodeSegment(documentId)}`;
}

/** Zwraca względny lub pełny adres pobierania dokumentu przychodu. */
/** Adres pliku CSV z zestawieniem okresu (`GET /reports/summary.csv`), do pobrania w przeglądarce. */
export function reportSummaryCsvUrl(query: ReportSummaryQuery, baseUrl = ""): string {
  return `${baseUrl}${API_PREFIX}/reports/summary.csv${buildQuery({
    period: query.period,
    periodStart: query.periodStart,
    unitId: query.unitId,
  })}`;
}

/** Adres pliku ZIP dla biura rachunkowego (`GET /exports/accounting`), do pobrania w przeglądarce. */
export function accountingExportUrl(query: AccountingExportQuery, baseUrl = ""): string {
  return `${baseUrl}${API_PREFIX}/exports/accounting${buildQuery({
    month: query.month,
    unitId: query.unitId,
    settledOnly: query.settledOnly,
  })}`;
}

export function incomeDocumentUrl(incomeId: string, documentId: string, baseUrl = ""): string {
  return `${baseUrl}${API_PREFIX}/incomes/${encodeSegment(incomeId)}/documents/${encodeSegment(documentId)}`;
}

function buildQuery(entries: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

function buildCategoriesQuery(query?: ExpenseCategoriesQuery | IncomeCategoriesQuery): string {
  if (!query?.includeInactive) return "";
  return `?${new URLSearchParams({ includeInactive: query.includeInactive }).toString()}`;
}

function buildExpenseListQuery(query?: ExpenseListQuery): string {
  if (!query) return "";
  const params = new URLSearchParams();
  if (query.scope !== undefined) params.set("scope", query.scope);
  if (query.status !== undefined) params.set("status", query.status);
  if (query.unitId !== undefined) params.set("unitId", query.unitId);
  if (query.categoryId !== undefined) params.set("categoryId", query.categoryId);
  if (query.accountId !== undefined) params.set("accountId", query.accountId);
  if (query.toComplete !== undefined) params.set("toComplete", query.toComplete);
  if (query.month !== undefined) params.set("month", query.month);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.cursor !== undefined) params.set("cursor", query.cursor);
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

export function createClient({ baseUrl = "", getToken, fetch: fetchImpl = fetch }: ClientOptions = {}) {
  async function send(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { Accept: "application/json" };
    const isFormData = typeof FormData !== "undefined" && body instanceof FormData;
    if (body !== undefined && !isFormData) {
      headers["Content-Type"] = "application/json";
    }
    const token = getToken ? await getToken() : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      return await fetchImpl(`${baseUrl}${API_PREFIX}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
        credentials: getToken ? "omit" : "same-origin",
      });
    } catch {
      throw new ApiError(0, {
        code: "INTERNAL_ERROR",
        message: "Brak połączenia z serwerem FynraFinance",
        details: [],
      });
    }
  }

  async function requestEnvelope<T>(method: string, path: string, body?: unknown): Promise<ApiResponse<T>> {
    const response = await send(method, path, body);
    const payload = (await response.json().catch(() => null)) as ApiResponse<T> | null;
    if (!response.ok || !payload || payload.error) {
      throw new ApiError(
        response.status,
        payload?.error ?? { code: "INTERNAL_ERROR", message: `Błąd serwera (${response.status})`, details: [] },
      );
    }
    return payload;
  }

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const payload = await requestEnvelope<T>(method, path, body);
    return payload.data as T;
  }

  async function requestPaginated<T>(method: string, path: string): Promise<PaginatedResult<T>> {
    const payload = await requestEnvelope<T[]>(method, path);
    return {
      items: payload.data ?? [],
      nextCursor: typeof payload.meta.nextCursor === "string" ? payload.meta.nextCursor : null,
    };
  }

  async function requestVoid(method: string, path: string): Promise<void> {
    const response = await send(method, path);
    if (response.status === 204) return;
    const payload = (await response.json().catch(() => null)) as ApiResponse<unknown> | null;
    if (!response.ok || payload?.error) {
      throw new ApiError(
        response.status,
        payload?.error ?? { code: "INTERNAL_ERROR", message: `Błąd serwera (${response.status})`, details: [] },
      );
    }
  }

  return {
    session: {
      me: () => request<Me>("GET", "/me"),
      /**
       * Wylogowanie w przeglądarce (BFF): serwer kończy sesję i unieważnia token w Core. Odpowiedź to
       * przekierowanie, którego nie śledzimy; potem wystarczy ponownie zapytać o `me`.
       */
      signOut: async () => {
        await fetchImpl(`${baseUrl}/api/auth/sign-out`, {
          method: "POST",
          credentials: "same-origin",
          redirect: "manual",
        });
      },
    },
    units: {
      list: () => request<UnitsDirectory>("GET", "/units"),
    },
    projects: {
      /** Projekty z KivoTasks do wyboru przy wydatku i przychodzie. */
      list: () => request<ProjectList>("GET", "/projects"),
    },
    settings: {
      get: () => request<CompanySettings>("GET", "/settings"),
      update: (input: UpdateCompanySettingsInput) => request<CompanySettings>("PATCH", "/settings", input),
    },
    categories: {
      list: (query?: ExpenseCategoriesQuery) =>
        request<ExpenseCategoriesList>("GET", `/expense-categories${buildCategoriesQuery(query)}`),
      create: (input: CreateExpenseCategoryInput) => request<ExpenseCategory>("POST", "/expense-categories", input),
      update: (id: string, input: UpdateExpenseCategoryInput) =>
        request<ExpenseCategory>("PATCH", `/expense-categories/${encodeSegment(id)}`, input),
      delete: (id: string) => requestVoid("DELETE", `/expense-categories/${encodeSegment(id)}`),
    },
    expenses: {
      list: (query?: ExpenseListQuery) =>
        requestPaginated<ExpenseListItem>("GET", `/expenses${buildExpenseListQuery(query)}`),
      create: (input: CreateExpenseInput) => request<Expense>("POST", "/expenses", input),
      get: (id: string) => request<Expense>("GET", `/expenses/${encodeSegment(id)}`),
      update: (id: string, input: UpdateExpenseInput) =>
        request<Expense>("PATCH", `/expenses/${encodeSegment(id)}`, input),
      delete: (id: string) => requestVoid("DELETE", `/expenses/${encodeSegment(id)}`),
      submit: (id: string) => request<Expense>("POST", `/expenses/${encodeSegment(id)}/submit`),
      withdraw: (id: string) => request<Expense>("POST", `/expenses/${encodeSegment(id)}/withdraw`),
      approve: (id: string) => request<Expense>("POST", `/expenses/${encodeSegment(id)}/approve`),
      reject: (id: string, input: RejectExpenseInput) =>
        request<Expense>("POST", `/expenses/${encodeSegment(id)}/reject`, input),
      settle: (id: string) => request<Expense>("POST", `/expenses/${encodeSegment(id)}/settle`),
      setExchangeRate: (id: string, input: SetExchangeRateInput) =>
        request<Expense>("PUT", `/expenses/${encodeSegment(id)}/exchange-rate`, input),
      setProject: (id: string, input: SetExpenseProjectInput) =>
        request<Expense>("PUT", `/expenses/${encodeSegment(id)}/project`, input),
      uploadDocument: (id: string, file: Blob, fileName: string) => {
        const formData = new FormData();
        formData.append("file", file, fileName);
        return request<ExpenseDocument>("POST", `/expenses/${encodeSegment(id)}/documents`, formData);
      },
      deleteDocument: (id: string, documentId: string) =>
        requestVoid("DELETE", `/expenses/${encodeSegment(id)}/documents/${encodeSegment(documentId)}`),
      documentUrl: (id: string, documentId: string) => expenseDocumentUrl(id, documentId, baseUrl),
      budgetImpact: (id: string) =>
        request<ExpenseBudgetImpactList>("GET", `/expenses/${encodeSegment(id)}/budget-impact`),
    },
    incomeCategories: {
      list: (query?: IncomeCategoriesQuery) =>
        request<IncomeCategoriesList>("GET", `/income-categories${buildCategoriesQuery(query)}`),
      create: (input: CreateIncomeCategoryInput) => request<IncomeCategory>("POST", "/income-categories", input),
      update: (id: string, input: UpdateIncomeCategoryInput) =>
        request<IncomeCategory>("PATCH", `/income-categories/${encodeSegment(id)}`, input),
      delete: (id: string) => requestVoid("DELETE", `/income-categories/${encodeSegment(id)}`),
    },
    incomes: {
      list: (query?: IncomeListQuery) =>
        requestPaginated<IncomeListItem>(
          "GET",
          `/incomes${buildQuery({
            unitId: query?.unitId,
            categoryId: query?.categoryId,
            month: query?.month,
            limit: query?.limit,
            cursor: query?.cursor,
          })}`,
        ),
      create: (input: CreateIncomeInput) => request<Income>("POST", "/incomes", input),
      get: (id: string) => request<Income>("GET", `/incomes/${encodeSegment(id)}`),
      update: (id: string, input: UpdateIncomeInput) =>
        request<Income>("PATCH", `/incomes/${encodeSegment(id)}`, input),
      delete: (id: string) => requestVoid("DELETE", `/incomes/${encodeSegment(id)}`),
      setExchangeRate: (id: string, input: SetExchangeRateInput) =>
        request<Income>("PUT", `/incomes/${encodeSegment(id)}/exchange-rate`, input),
      uploadDocument: (id: string, file: Blob, fileName: string) => {
        const formData = new FormData();
        formData.append("file", file, fileName);
        return request<IncomeDocument>("POST", `/incomes/${encodeSegment(id)}/documents`, formData);
      },
      deleteDocument: (id: string, documentId: string) =>
        requestVoid("DELETE", `/incomes/${encodeSegment(id)}/documents/${encodeSegment(documentId)}`),
      documentUrl: (id: string, documentId: string) => incomeDocumentUrl(id, documentId, baseUrl),
    },
    budgets: {
      list: (query: BudgetListQuery) =>
        request<BudgetList>(
          "GET",
          `/budgets${buildQuery({ year: String(query.year), period: query.period, unitId: query.unitId })}`,
        ),
      /** Tworzy budżet; z `wholeYear: true` od razu budżety na każdy miesiąc albo kwartał roku. */
      create: (input: CreateBudgetInput) => request<BudgetList>("POST", "/budgets", input),
      get: (id: string) => request<BudgetDetail>("GET", `/budgets/${encodeSegment(id)}`),
      update: (id: string, input: UpdateBudgetInput) =>
        request<Budget>("PATCH", `/budgets/${encodeSegment(id)}`, input),
      delete: (id: string) => requestVoid("DELETE", `/budgets/${encodeSegment(id)}`),
    },
    reports: {
      summary: (query: ReportSummaryQuery) =>
        request<ReportSummary>(
          "GET",
          `/reports/summary${buildQuery({ period: query.period, periodStart: query.periodStart, unitId: query.unitId })}`,
        ),
      laborCosts: (query: ReportSummaryQuery) =>
        request<LaborCostReport>(
          "GET",
          `/reports/labor-costs${buildQuery({ period: query.period, periodStart: query.periodStart, unitId: query.unitId })}`,
        ),
      summaryCsvUrl: (query: ReportSummaryQuery) => reportSummaryCsvUrl(query, baseUrl),
    },
    exports: {
      accountingUrl: (query: AccountingExportQuery) => accountingExportUrl(query, baseUrl),
    },
    inbox: {
      list: (query?: InboxListQuery) =>
        requestPaginated<InboxItem>(
          "GET",
          `/inbox${buildQuery({ status: query?.status, limit: query?.limit, cursor: query?.cursor })}`,
        ),
      summary: () => request<InboxSummary>("GET", "/inbox/summary"),
      update: (id: string, input: UpdateInboxItemInput) =>
        request<InboxItem>("PATCH", `/inbox/${encodeSegment(id)}`, input),
      markAllRead: () => request<InboxSummary>("POST", "/inbox/read-all"),
    },
  };
}

export {
  BUDGET_ALERT_THRESHOLDS,
  MAX_EXPORT_DOCUMENTS,
  BUDGET_PERIODS,
  DOCUMENT_CONTENT_TYPES,
  EXCHANGE_RATE_SOURCES,
  EXPENSE_EVENT_TYPES,
  EXPENSE_SCOPES,
  EXPENSE_STATUSES,
  MAX_DOCUMENT_BYTES,
  MAX_EXPENSE_AMOUNT,
  SUPPORTED_CURRENCIES,
  VAT_RATES,
  type Budget,
  type BudgetDetail,
  type BudgetExpense,
  type BudgetList,
  type BudgetListQuery,
  type BudgetPeriod,
  type Capabilities,
  type CompanySettings,
  type CreateBudgetInput,
  type CreateExpenseCategoryInput,
  type CreateExpenseInput,
  type CreateIncomeCategoryInput,
  type CreateIncomeInput,
  type Currency,
  type DateOnly,
  type DocumentContentType,
  type ExchangeRateSource,
  type Expense,
  type ExpenseBudgetImpact,
  type ExpenseBudgetImpactList,
  type ExpenseCategoriesQuery,
  type ExpenseCategory,
  type ExpenseCategoriesList,
  type ExpenseDocument,
  type ExpenseEvent,
  type ExpenseEventType,
  type ExpenseLine,
  type ExpenseLineInput,
  type ExpenseList,
  type ExpenseListItem,
  type ExpenseListQuery,
  type ExpenseScope,
  type ExpenseSource,
  type ExpenseStatus,
  type InboxBudgetAlert,
  type InboxItem,
  type InboxListQuery,
  type InboxStatus,
  type InboxSummary,
  type Income,
  type IncomeCategoriesList,
  type IncomeCategoriesQuery,
  type IncomeCategory,
  type IncomeDocument,
  type IncomeLine,
  type IncomeLineInput,
  type IncomeListItem,
  type IncomeListQuery,
  type LaborCostMonthRow,
  type LaborCostProjectKind,
  type LaborCostProjectRow,
  type LaborCostReport,
  type LaborCostTotals,
  type LaborCostUnitRow,
  type Me,
  type PaginatedResult,
  type ProjectList,
  type ProjectRef,
  type AccountingExportQuery,
  type RejectExpenseInput,
  type RelatedExpense,
  type ReportCategoryRow,
  type ReportMonthRow,
  type ReportSummary,
  type ReportSummaryQuery,
  type ReportTotals,
  type ReportUnitRow,
  type SetExchangeRateInput,
  type SetExpenseProjectInput,
  type Unit,
  type UnitsDirectory,
  type UpdateBudgetInput,
  type UpdateCompanySettingsInput,
  type UpdateExpenseCategoryInput,
  type UpdateExpenseInput,
  type UpdateInboxItemInput,
  type UpdateIncomeCategoryInput,
  type UpdateIncomeInput,
  type VatRate,
  type YearMonth,
} from "@fynrafinance/contracts";
