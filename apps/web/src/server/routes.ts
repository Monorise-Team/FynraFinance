/**
 * Katalog ścieżek API FynraFinance (`/api/v1/*`): jedno źródło prawdy dla generatora OpenAPI 3.1
 * (`openapi.ts`) i testów zgodności z kontraktem produktu (ADR-0044, ADR-0046).
 *
 * Moduł celowo nie importuje `server-only` i używa wyłącznie składni usuwalnej typów TypeScript,
 * dzięki czemu Node 24 uruchamia generator OpenAPI bez dodatkowego kompilatora.
 */
import {
  API_PREFIX,
  Budget,
  BudgetDetail,
  BudgetList,
  BudgetPeriod,
  BudgetYear,
  CompanySettings,
  CreateBudgetInput,
  CreateExpenseCategoryInput,
  CreateExpenseInput,
  CreateIncomeCategoryInput,
  CreateIncomeInput,
  DOCUMENT_CONTENT_TYPES,
  Expense,
  ExpenseBudgetImpactList,
  ExpenseCategoriesList,
  ExpenseCategory,
  ExpenseDocument,
  ExpenseList,
  ExpenseScope,
  ExpenseStatus,
  Health,
  InboxItem,
  InboxList,
  InboxStatus,
  InboxSummary,
  Income,
  IncomeCategoriesList,
  IncomeCategory,
  IncomeDocument,
  IncomeList,
  LaborCostReport,
  Me,
  PageCursor,
  PageLimit,
  ProjectList,
  RejectExpenseInput,
  ReportSummary,
  ReportSummaryQuery,
  AccountingExportQuery,
  SetExchangeRateInput,
  SetExpenseProjectInput,
  UnitsDirectory,
  UpdateBudgetInput,
  UpdateCompanySettingsInput,
  UpdateExpenseCategoryInput,
  UpdateExpenseInput,
  UpdateInboxItemInput,
  UpdateIncomeCategoryInput,
  UpdateIncomeInput,
  YearMonth,
  type ErrorCode,
} from "@fynrafinance/contracts";
import { z } from "zod";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type RouteTag =
  | "System"
  | "Session"
  | "Units"
  | "Projects"
  | "ExpenseCategories"
  | "Expenses"
  | "ExpenseDocuments"
  | "IncomeCategories"
  | "Incomes"
  | "IncomeDocuments"
  | "Budgets"
  | "Inbox"
  | "Reports"
  | "Exports"
  | "Settings";

/**
 * Wymagane uwierzytelnienie trasy:
 * - `false`: publiczna (bez tokenu i bez sesji),
 * - `"session"`: wyłącznie sesja BFF przeglądarki w ciasteczku `HttpOnly`,
 * - `"user"`: token użytkownika `Bearer` albo sesja BFF przeglądarki.
 */
export type RouteAuth = false | "session" | "user";

export interface TagDefinition {
  name: RouteTag;
  description: string;
}

export const TAGS: readonly TagDefinition[] = [
  { name: "System", description: "Stan usługi FynraFinance." },
  { name: "Session", description: "Dane zalogowanej osoby, firmy i możliwości widoczne w przeglądarce (BFF)." },
  { name: "Units", description: "Jednostki firmy z MonoriseCore (miejsca powstawania kosztów)." },
  { name: "Projects", description: "Projekty z KivoTasks do wyboru przy wydatkach i przychodach." },
  { name: "ExpenseCategories", description: "Kategorie wydatków firmy." },
  { name: "Expenses", description: "Wydatki, obieg akceptacji, rozliczenia i kursy walut." },
  { name: "ExpenseDocuments", description: "Dokumenty (faktury i paragony) przypisane do wydatków." },
  { name: "IncomeCategories", description: "Kategorie przychodów firmy." },
  { name: "Incomes", description: "Przychody firmy według jednostek i kategorii, z kursami walut." },
  { name: "IncomeDocuments", description: "Dokumenty (faktury sprzedaży) przypisane do przychodów." },
  {
    name: "Budgets",
    description: "Budżety jednostek i kategorii na miesiąc, kwartał albo rok, z wykonaniem i progami 80% i 100%.",
  },
  { name: "Inbox", description: "Skrzynka zalogowanej osoby w FynraFinance (ostrzeżenia o budżetach)." },
  {
    name: "Reports",
    description: "Przychody, koszty i wynik jednostek według kategorii i miesięcy, netto w złotych.",
  },
  { name: "Exports", description: "Eksport miesiąca dla biura rachunkowego: pliki CSV i dokumenty w ZIP-ie." },
  { name: "Settings", description: "Ustawienia FynraFinance dla całej firmy." },
];

export type SuccessStatus = 200 | 201 | 204;
export type ErrorStatus = 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 503;
export type RouteErrors = Partial<Record<ErrorStatus, readonly ErrorCode[]>>;

export interface ParameterDefinition {
  name: string;
  in: "path" | "query";
  required: boolean;
  description: string;
  schema: z.ZodType;
}

export interface RouteDefinition {
  method: HttpMethod;
  /** Ścieżka w formacie OpenAPI (np. `/api/v1/me`). */
  path: string;
  operationId: string;
  tag: RouteTag;
  summary: string;
  description?: string;
  auth: RouteAuth;
  /** Kod odpowiedzi sukcesu. */
  successStatus: SuccessStatus;
  /** Czy odpowiedź sukcesu jest owinięta w kopertę `{ data, meta, error }` (nie dotyczy 204 i odpowiedzi binarnych). */
  envelope: boolean;
  /** Czy odpowiedź używa stronicowania kursorowego (`ApiListMeta` z `nextCursor`). */
  paginated?: boolean;
  /** Parametry ścieżki (`path`) i zapytania (`query`). */
  parameters?: readonly ParameterDefinition[];
  /** Nazwa i schemat treści żądania (dla POST/PUT/PATCH). */
  requestBodySchemaName?: string;
  requestBodySchema?: z.ZodType;
  /** Typ treści żądania (domyślnie `application/json`; np. `multipart/form-data` dla plików). */
  requestBodyContentType?: "application/json" | "multipart/form-data";
  /** Surowy schemat treści żądania (np. dla `multipart/form-data`). */
  requestBodyRawSchema?: Record<string, unknown>;
  requestBodyRequired?: boolean;
  requestBodyDescription?: string;
  /** Nazwa schematu danych w `components/schemas` (brak przy 204 i odpowiedziach binarnych). */
  dataSchemaName?: string;
  dataSchema?: z.ZodType;
  /** Nazwa schematu odpowiedzi w `components/schemas` dla odpowiedzi z kopertą (np. `MeResponse`). */
  responseSchemaName?: string;
  /** Czy odpowiedź sukcesu jest strumieniem binarnym (poza kopertą JSON). */
  binaryResponse?: {
    readonly contentTypes: readonly string[];
    readonly notModifiedDescription?: string;
  };
  responseDescription: string;
  errors: RouteErrors;
}

const UuidSchema = z.uuid();
const BooleanStringParamSchema = z.enum(["true", "false"]);

const REPORT_QUERY_PARAMS: readonly ParameterDefinition[] = [
  {
    name: "period",
    in: "query",
    required: true,
    description: "Rodzaj okresu: `MONTH`, `QUARTER` albo `YEAR`.",
    schema: ReportSummaryQuery.shape.period,
  },
  {
    name: "periodStart",
    in: "query",
    required: true,
    description: "Pierwszy dzień okresu (`RRRR-MM-DD`): 1. dzień miesiąca, kwartału albo roku.",
    schema: ReportSummaryQuery.shape.periodStart,
  },
  {
    name: "unitId",
    in: "query",
    required: false,
    description: "Jednostka firmy razem z jej poddrzewem; bez niej cały zakres `fynrafinance.reports.read`.",
    schema: UuidSchema,
  },
];

const REPORT_ERRORS: RouteErrors = {
  401: ["UNAUTHENTICATED"],
  403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
  422: ["VALIDATION_FAILED"],
  500: ["INTERNAL_ERROR"],
  503: ["INTERNAL_ERROR"],
};

const EXPENSE_ID_PARAM: ParameterDefinition = {
  name: "id",
  in: "path",
  required: true,
  description: "Identyfikator wydatku (UUID).",
  schema: UuidSchema,
};

const CATEGORY_ID_PARAM: ParameterDefinition = {
  name: "id",
  in: "path",
  required: true,
  description: "Identyfikator kategorii wydatku (UUID).",
  schema: UuidSchema,
};

const DOCUMENT_ID_PARAM: ParameterDefinition = {
  name: "documentId",
  in: "path",
  required: true,
  description: "Identyfikator dokumentu wydatku (UUID).",
  schema: UuidSchema,
};

const INCOME_ID_PARAM: ParameterDefinition = {
  name: "id",
  in: "path",
  required: true,
  description: "Identyfikator przychodu (UUID).",
  schema: UuidSchema,
};

const INCOME_CATEGORY_ID_PARAM: ParameterDefinition = {
  name: "id",
  in: "path",
  required: true,
  description: "Identyfikator kategorii przychodu (UUID).",
  schema: UuidSchema,
};

const INCOME_DOCUMENT_ID_PARAM: ParameterDefinition = {
  name: "documentId",
  in: "path",
  required: true,
  description: "Identyfikator dokumentu przychodu (UUID).",
  schema: UuidSchema,
};

const BUDGET_ID_PARAM: ParameterDefinition = {
  name: "id",
  in: "path",
  required: true,
  description: "Identyfikator budżetu (UUID).",
  schema: UuidSchema,
};

const INBOX_ITEM_ID_PARAM: ParameterDefinition = {
  name: "id",
  in: "path",
  required: true,
  description: "Identyfikator wpisu skrzynki (UUID).",
  schema: UuidSchema,
};

export const ROUTES = {
  getHealth: {
    method: "GET",
    path: `${API_PREFIX}/health`,
    operationId: "getHealth",
    tag: "System",
    summary: "Stan usługi FynraFinance",
    description: "Publiczna kontrola zdrowia serwera API bez sprawdzania bazy danych i MonoriseCore.",
    auth: false,
    successStatus: 200,
    envelope: true,
    dataSchemaName: "Health",
    dataSchema: Health,
    responseSchemaName: "HealthResponse",
    responseDescription: "Usługa działa.",
    errors: {
      500: ["INTERNAL_ERROR"],
    },
  },
  getMe: {
    method: "GET",
    path: `${API_PREFIX}/me`,
    operationId: "getMe",
    tag: "Session",
    summary: "Zalogowana osoba, firma i możliwości w FynraFinance",
    description:
      "Zwraca profil osoby i firmy oraz pole `apps` (ADR-0118) pobrane z MonoriseCore (`GET /core/v1/me`), a także pole `capabilities` wyliczone " +
      "z migawki uprawnień produktu `fynrafinance`. Dostępne wyłącznie przez sesję BFF przeglądarki (ciasteczko); " +
      "wywołania z tokenem Bearer otrzymują `403 PERMISSION_DENIED`, bo profil osoby i firmy pobierają bezpośrednio z Core API. " +
      "W trybie wsparcia (ADR-0119) pole `support` ma termin końca dostępu, a `account.email` jest puste.",
    auth: "session",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "Me",
    dataSchema: Me,
    responseSchemaName: "MeResponse",
    responseDescription: "Profil zalogowanej osoby, firma i możliwości w interfejsie.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listUnits: {
    method: "GET",
    path: `${API_PREFIX}/units`,
    operationId: "listUnits",
    tag: "Units",
    summary: "Aktywne jednostki firmy i jednostki zalogowanej osoby",
    description:
      "Zwraca aktywne jednostki firmy pobrane z MonoriseCore (`GET /core/v1/units`) oraz identyfikatory jednostek, " +
      "do których należy zalogowana osoba (`myUnitIds`). Dostępne wyłącznie w sesji przeglądarki (BFF).",
    auth: "session",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "UnitsDirectory",
    dataSchema: UnitsDirectory,
    responseSchemaName: "UnitsDirectoryResponse",
    responseDescription: "Lista aktywnych jednostek firmy oraz jednostki przypisane do osoby.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listProjects: {
    method: "GET",
    path: `${API_PREFIX}/projects`,
    operationId: "listProjects",
    tag: "Projects",
    summary: "Projekty do wyboru przy wydatku i przychodzie",
    description:
      "Wymaga `fynrafinance.entries.manage` w dowolnej jednostce. Zwraca niezarchiwizowane projekty z KivoTasks " +
      "alfabetycznie; firma bez KivoTasks dostaje pustą listę.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "ProjectList",
    dataSchema: ProjectList,
    responseSchemaName: "ProjectListResponse",
    responseDescription: "Projekty z KivoTasks.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listExpenseCategories: {
    method: "GET",
    path: `${API_PREFIX}/expense-categories`,
    operationId: "listExpenseCategories",
    tag: "ExpenseCategories",
    summary: "Lista kategorii wydatków firmy",
    description:
      "Przy pierwszym odczycie w nowej firmie dodaje domyślną listę kategorii. Parametr `includeInactive=true` " +
      "wymaga uprawnienia `fynrafinance.settings.manage` w zakresie całej firmy.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [
      {
        name: "includeInactive",
        in: "query",
        required: false,
        description: "Czy dołączyć wyłączone kategorie (`true` wymaga `fynrafinance.settings.manage` w całej firmie).",
        schema: BooleanStringParamSchema,
      },
    ],
    dataSchemaName: "ExpenseCategoriesList",
    dataSchema: ExpenseCategoriesList,
    responseSchemaName: "ExpenseCategoriesListResponse",
    responseDescription: "Lista kategorii wydatków firmy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createExpenseCategory: {
    method: "POST",
    path: `${API_PREFIX}/expense-categories`,
    operationId: "createExpenseCategory",
    tag: "ExpenseCategories",
    summary: "Dodanie nowej kategorii wydatków",
    description: "Wymaga `fynrafinance.settings.manage` w zakresie całej firmy (`ORGANIZATION`).",
    auth: "user",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateExpenseCategoryInput",
    requestBodySchema: CreateExpenseCategoryInput,
    dataSchemaName: "ExpenseCategory",
    dataSchema: ExpenseCategory,
    responseSchemaName: "ExpenseCategoryResponse",
    responseDescription: "Utworzona kategoria wydatków.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateExpenseCategory: {
    method: "PATCH",
    path: `${API_PREFIX}/expense-categories/{id}`,
    operationId: "updateExpenseCategory",
    tag: "ExpenseCategories",
    summary: "Zmiana nazwy, aktywności albo kolejności kategorii wydatków",
    description: "Wymaga `fynrafinance.settings.manage` w zakresie całej firmy (`ORGANIZATION`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [CATEGORY_ID_PARAM],
    requestBodySchemaName: "UpdateExpenseCategoryInput",
    requestBodySchema: UpdateExpenseCategoryInput,
    dataSchemaName: "ExpenseCategory",
    dataSchema: ExpenseCategory,
    responseSchemaName: "ExpenseCategoryResponse",
    responseDescription: "Zaktualizowana kategoria wydatków.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteExpenseCategory: {
    method: "DELETE",
    path: `${API_PREFIX}/expense-categories/{id}`,
    operationId: "deleteExpenseCategory",
    tag: "ExpenseCategories",
    summary: "Usunięcie nieużywanej kategorii wydatków",
    description:
      "Wymaga `fynrafinance.settings.manage` w zakresie całej firmy. Kategoria powiązana z wydatkami zwraca `409 CATEGORY_IN_USE`.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [CATEGORY_ID_PARAM],
    responseDescription: "Kategoria została usunięta.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CATEGORY_IN_USE"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listExpenses: {
    method: "GET",
    path: `${API_PREFIX}/expenses`,
    operationId: "listExpenses",
    tag: "Expenses",
    summary: "Lista wydatków z filtrowaniem i stronicowaniem kursorowym",
    description:
      "`scope=mine` zwraca wyłącznie własne wydatki (zawsze z szkicami). `scope=all` obejmuje także wydatki " +
      "innych osób (poza szkicami) z jednostek objętych zakresem `expenses.read`, `expenses.approve` lub `entries.manage`. " +
      "Osoba z `entries.manage` w zakresie całej firmy widzi w nim także faktury za Monorise do uzupełnienia (ADR-0127).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      {
        name: "scope",
        in: "query",
        required: false,
        description: "Zakres listy: `mine` (domyślnie) lub `all`.",
        schema: ExpenseScope,
      },
      {
        name: "status",
        in: "query",
        required: false,
        description: "Filtr po statusie wydatku.",
        schema: ExpenseStatus,
      },
      {
        name: "unitId",
        in: "query",
        required: false,
        description: "Filtr po jednostce firmy (obejmuje również jej poddrzewo jednostek).",
        schema: UuidSchema,
      },
      {
        name: "categoryId",
        in: "query",
        required: false,
        description: "Filtr po kategorii wydatku.",
        schema: UuidSchema,
      },
      {
        name: "accountId",
        in: "query",
        required: false,
        description: "Filtr po autorze wydatku (identyfikator konta Core).",
        schema: UuidSchema,
      },
      {
        name: "toComplete",
        in: "query",
        required: false,
        description: "`true`: tylko faktury za Monorise do uzupełnienia, czyli szkice i odrzucone.",
        schema: BooleanStringParamSchema,
      },
      {
        name: "month",
        in: "query",
        required: false,
        description: "Filtr po miesiącu daty dokumentu (`RRRR-MM`).",
        schema: YearMonth,
      },
      {
        name: "limit",
        in: "query",
        required: false,
        description: "Liczba rekordów na stronę (1–100, domyślnie 50).",
        schema: PageLimit,
      },
      {
        name: "cursor",
        in: "query",
        required: false,
        description: "Kursor kolejnej strony zwrócony w `meta.nextCursor`.",
        schema: PageCursor,
      },
    ],
    dataSchemaName: "ExpenseList",
    dataSchema: ExpenseList,
    responseSchemaName: "ExpenseListResponse",
    responseDescription: "Strona listy wydatków wraz z kursorem kolejnej strony.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createExpense: {
    method: "POST",
    path: `${API_PREFIX}/expenses`,
    operationId: "createExpense",
    tag: "Expenses",
    summary: "Utworzenie szkicu wydatku",
    description: "Wymaga `fynrafinance.expenses.submit`. Tworzy wydatek w stanie `DRAFT` dla zalogowanej osoby.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateExpenseInput",
    requestBodySchema: CreateExpenseInput,
    dataSchemaName: "Expense",
    dataSchema: Expense,
    responseSchemaName: "ExpenseResponse",
    responseDescription: "Utworzony szkic wydatku.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getExpense: {
    method: "GET",
    path: `${API_PREFIX}/expenses/{id}`,
    operationId: "getExpense",
    tag: "Expenses",
    summary: "Szczegóły wydatku",
    description: "Zwraca wydatek z pozycjami, dokumentami i historią. Wydatki spoza zasięgu zwracają `404 NOT_FOUND`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [EXPENSE_ID_PARAM],
    dataSchemaName: "Expense",
    dataSchema: Expense,
    responseSchemaName: "ExpenseResponse",
    responseDescription: "Szczegóły wydatku.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateExpense: {
    method: "PATCH",
    path: `${API_PREFIX}/expenses/{id}`,
    operationId: "updateExpense",
    tag: "Expenses",
    summary: "Edycja szkicu albo odrzuconego wydatku",
    description:
      "Dostępna wyłącznie dla autora w stanie `DRAFT` lub `REJECTED`. Edycja wydatku `REJECTED` cofa go do `DRAFT` " +
      "i czyści pola decyzji.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [EXPENSE_ID_PARAM],
    requestBodySchemaName: "UpdateExpenseInput",
    requestBodySchema: UpdateExpenseInput,
    dataSchemaName: "Expense",
    dataSchema: Expense,
    responseSchemaName: "ExpenseResponse",
    responseDescription: "Zaktualizowany wydatek.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteExpense: {
    method: "DELETE",
    path: `${API_PREFIX}/expenses/{id}`,
    operationId: "deleteExpense",
    tag: "Expenses",
    summary: "Usunięcie własnego szkicu wydatku",
    description: "Dostępne wyłącznie dla autora w stanie `DRAFT`. Usuwa także obiekty dokumentów z magazynu S3.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [EXPENSE_ID_PARAM],
    responseDescription: "Szkic wydatku został usunięty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  submitExpense: {
    method: "POST",
    path: `${API_PREFIX}/expenses/{id}/submit`,
    operationId: "submitExpense",
    tag: "Expenses",
    summary: "Złożenie wydatku do akceptacji",
    description:
      "Wymaga kompletnego szkicu (jednostka, aktywna kategoria, kontrahent, data dokumentu i pozycja z kwotą brutto > 0). " +
      "Dla walut obcych pobiera średni kurs NBP z dnia poprzedzającego datę dokumentu; przy awarii NBP składa wydatek " +
      "z pustym kursem (`needsExchangeRate: true`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [EXPENSE_ID_PARAM],
    dataSchemaName: "Expense",
    dataSchema: Expense,
    responseSchemaName: "ExpenseResponse",
    responseDescription: "Złożony wydatek.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  withdrawExpense: {
    method: "POST",
    path: `${API_PREFIX}/expenses/{id}/withdraw`,
    operationId: "withdrawExpense",
    tag: "Expenses",
    summary: "Wycofanie złożonego wydatku do szkicu",
    description: "Dostępne wyłącznie dla autora w stanie `SUBMITTED`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [EXPENSE_ID_PARAM],
    dataSchemaName: "Expense",
    dataSchema: Expense,
    responseSchemaName: "ExpenseResponse",
    responseDescription: "Wydatek wycofany do szkicu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  approveExpense: {
    method: "POST",
    path: `${API_PREFIX}/expenses/{id}/approve`,
    operationId: "approveExpense",
    tag: "Expenses",
    summary: "Akceptacja wydatku",
    description:
      "Wymaga uprawnienia `fynrafinance.expenses.approve` obejmującego jednostkę wydatku i stanu `SUBMITTED`. " +
      "Akceptacja własnego wydatku zwraca `403 SELF_APPROVAL_FORBIDDEN`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [EXPENSE_ID_PARAM],
    dataSchemaName: "Expense",
    dataSchema: Expense,
    responseSchemaName: "ExpenseResponse",
    responseDescription: "Zaakceptowany wydatek.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED", "SELF_APPROVAL_FORBIDDEN"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  rejectExpense: {
    method: "POST",
    path: `${API_PREFIX}/expenses/{id}/reject`,
    operationId: "rejectExpense",
    tag: "Expenses",
    summary: "Odrzucenie wydatku z podaniem powodu",
    description:
      "Wymaga uprawnienia `fynrafinance.expenses.approve` obejmującego jednostkę wydatku i stanu `SUBMITTED`. " +
      "Odrzucenie własnego wydatku zwraca `403 SELF_APPROVAL_FORBIDDEN`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [EXPENSE_ID_PARAM],
    requestBodySchemaName: "RejectExpenseInput",
    requestBodySchema: RejectExpenseInput,
    dataSchemaName: "Expense",
    dataSchema: Expense,
    responseSchemaName: "ExpenseResponse",
    responseDescription: "Odrzucony wydatek.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED", "SELF_APPROVAL_FORBIDDEN"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  settleExpense: {
    method: "POST",
    path: `${API_PREFIX}/expenses/{id}/settle`,
    operationId: "settleExpense",
    tag: "Expenses",
    summary: "Rozliczenie zaakceptowanego wydatku",
    description:
      "Wymaga uprawnienia `fynrafinance.entries.manage` obejmującego jednostkę wydatku i stanu `APPROVED`. " +
      "Wydatek w walucie obcej bez kursu zwraca `409 EXCHANGE_RATE_REQUIRED`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [EXPENSE_ID_PARAM],
    dataSchemaName: "Expense",
    dataSchema: Expense,
    responseSchemaName: "ExpenseResponse",
    responseDescription: "Rozliczony wydatek.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT", "EXCHANGE_RATE_REQUIRED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  setExpenseProject: {
    method: "PUT",
    path: `${API_PREFIX}/expenses/{id}/project`,
    operationId: "setExpenseProject",
    tag: "Expenses",
    summary: "Wybór projektu wydatku",
    description:
      "Wymaga `fynrafinance.entries.manage` obejmującego jednostkę wydatku. Projekt można wybrać, zmienić i usunąć " +
      "(`null`) od złożenia wydatku, także po rozliczeniu; szkic i odrzucony wydatek zwracają `409 CONFLICT`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [EXPENSE_ID_PARAM],
    requestBodySchemaName: "SetExpenseProjectInput",
    requestBodySchema: SetExpenseProjectInput,
    dataSchemaName: "Expense",
    dataSchema: Expense,
    responseSchemaName: "ExpenseResponse",
    responseDescription: "Wydatek z wybranym projektem.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  setExpenseExchangeRate: {
    method: "PUT",
    path: `${API_PREFIX}/expenses/{id}/exchange-rate`,
    operationId: "setExpenseExchangeRate",
    tag: "Expenses",
    summary: "Ręczne ustawienie albo zmiana kursu waluty obcej",
    description:
      "Wymaga uprawnienia `fynrafinance.entries.manage` obejmującego jednostkę wydatku oraz stanu `SUBMITTED` lub `APPROVED`. " +
      "Przelicza kwoty PLN pozycji i dopisuje zdarzenie `RATE_CHANGED`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [EXPENSE_ID_PARAM],
    requestBodySchemaName: "SetExchangeRateInput",
    requestBodySchema: SetExchangeRateInput,
    dataSchemaName: "Expense",
    dataSchema: Expense,
    responseSchemaName: "ExpenseResponse",
    responseDescription: "Wydatek z zaktualizowanym kursem waluty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  uploadExpenseDocument: {
    method: "POST",
    path: `${API_PREFIX}/expenses/{id}/documents`,
    operationId: "uploadExpenseDocument",
    tag: "ExpenseDocuments",
    summary: "Wysłanie dokumentu (zdjęcia lub PDF) do wydatku",
    description:
      "Dostępne wyłącznie dla autora wydatku w stanie `DRAFT` lub `REJECTED`. Weryfikuje bajty magiczne (PNG, JPEG, WebP, HEIC, PDF) oraz limit 25 MB.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    parameters: [EXPENSE_ID_PARAM],
    requestBodyContentType: "multipart/form-data",
    requestBodyRawSchema: {
      type: "object",
      required: ["file"],
      properties: {
        file: {
          type: "string",
          contentMediaType: "application/octet-stream",
        },
      },
    },
    requestBodyDescription: "Plik dokumentu w polu `file` (maks. 25 MB; PNG, JPEG, WebP, HEIC lub PDF).",
    dataSchemaName: "ExpenseDocument",
    dataSchema: ExpenseDocument,
    responseSchemaName: "ExpenseDocumentResponse",
    responseDescription: "Zapisany dokument wydatku.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT", "STORAGE_QUOTA_EXCEEDED"],
      413: ["PAYLOAD_TOO_LARGE"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  downloadExpenseDocument: {
    method: "GET",
    path: `${API_PREFIX}/expenses/{id}/documents/{documentId}`,
    operationId: "downloadExpenseDocument",
    tag: "ExpenseDocuments",
    summary: "Pobranie zawartości dokumentu wydatku",
    description:
      "Dostępne dla każdej osoby widzącej wydatek. Zwraca strumień binarny z nagłówkami `Content-Disposition: attachment` i `X-Content-Type-Options: nosniff`.",
    auth: "user",
    successStatus: 200,
    envelope: false,
    parameters: [EXPENSE_ID_PARAM, DOCUMENT_ID_PARAM],
    binaryResponse: {
      contentTypes: DOCUMENT_CONTENT_TYPES,
      notModifiedDescription: "Dokument nie zmienił się (ETag zgodny z `If-None-Match`).",
    },
    responseDescription: "Binarna zawartość dokumentu wydatku.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteExpenseDocument: {
    method: "DELETE",
    path: `${API_PREFIX}/expenses/{id}/documents/{documentId}`,
    operationId: "deleteExpenseDocument",
    tag: "ExpenseDocuments",
    summary: "Usunięcie dokumentu z wydatku",
    description: "Dostępne wyłącznie dla autora wydatku w stanie `DRAFT` lub `REJECTED`.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [EXPENSE_ID_PARAM, DOCUMENT_ID_PARAM],
    responseDescription: "Dokument został usunięty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listIncomeCategories: {
    method: "GET",
    path: `${API_PREFIX}/income-categories`,
    operationId: "listIncomeCategories",
    tag: "IncomeCategories",
    summary: "Lista kategorii przychodów firmy",
    description:
      "Przy pierwszym odczycie w nowej firmie dodaje domyślną listę kategorii przychodów. Parametr `includeInactive=true` " +
      "wymaga uprawnienia `fynrafinance.settings.manage` w zakresie całej firmy.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [
      {
        name: "includeInactive",
        in: "query",
        required: false,
        description: "Czy dołączyć wyłączone kategorie (`true` wymaga `fynrafinance.settings.manage` w całej firmie).",
        schema: BooleanStringParamSchema,
      },
    ],
    dataSchemaName: "IncomeCategoriesList",
    dataSchema: IncomeCategoriesList,
    responseSchemaName: "IncomeCategoriesListResponse",
    responseDescription: "Lista kategorii przychodów firmy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createIncomeCategory: {
    method: "POST",
    path: `${API_PREFIX}/income-categories`,
    operationId: "createIncomeCategory",
    tag: "IncomeCategories",
    summary: "Dodanie nowej kategorii przychodów",
    description: "Wymaga `fynrafinance.settings.manage` w zakresie całej firmy (`ORGANIZATION`).",
    auth: "user",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateIncomeCategoryInput",
    requestBodySchema: CreateIncomeCategoryInput,
    dataSchemaName: "IncomeCategory",
    dataSchema: IncomeCategory,
    responseSchemaName: "IncomeCategoryResponse",
    responseDescription: "Utworzona kategoria przychodów.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateIncomeCategory: {
    method: "PATCH",
    path: `${API_PREFIX}/income-categories/{id}`,
    operationId: "updateIncomeCategory",
    tag: "IncomeCategories",
    summary: "Zmiana nazwy, aktywności albo kolejności kategorii przychodów",
    description: "Wymaga `fynrafinance.settings.manage` w zakresie całej firmy (`ORGANIZATION`).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [INCOME_CATEGORY_ID_PARAM],
    requestBodySchemaName: "UpdateIncomeCategoryInput",
    requestBodySchema: UpdateIncomeCategoryInput,
    dataSchemaName: "IncomeCategory",
    dataSchema: IncomeCategory,
    responseSchemaName: "IncomeCategoryResponse",
    responseDescription: "Zaktualizowana kategoria przychodów.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteIncomeCategory: {
    method: "DELETE",
    path: `${API_PREFIX}/income-categories/{id}`,
    operationId: "deleteIncomeCategory",
    tag: "IncomeCategories",
    summary: "Usunięcie nieużywanej kategorii przychodów",
    description:
      "Wymaga `fynrafinance.settings.manage` w zakresie całej firmy. Kategoria powiązana z przychodami zwraca `409 CATEGORY_IN_USE`.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [INCOME_CATEGORY_ID_PARAM],
    responseDescription: "Kategoria została usunięta.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CATEGORY_IN_USE"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listIncomes: {
    method: "GET",
    path: `${API_PREFIX}/incomes`,
    operationId: "listIncomes",
    tag: "Incomes",
    summary: "Lista przychodów z filtrowaniem i stronicowaniem kursorowym",
    description:
      "Zwraca przychody jednostek objętych zakresem `fynrafinance.reports.read` lub `fynrafinance.entries.manage`, " +
      "od najnowszej daty dokumentu. Bez żadnego z tych uprawnień zwraca `403 PERMISSION_DENIED`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      {
        name: "unitId",
        in: "query",
        required: false,
        description: "Filtr po jednostce firmy (obejmuje również jej poddrzewo jednostek).",
        schema: UuidSchema,
      },
      {
        name: "categoryId",
        in: "query",
        required: false,
        description: "Filtr po kategorii przychodu.",
        schema: UuidSchema,
      },
      {
        name: "month",
        in: "query",
        required: false,
        description: "Filtr po miesiącu daty dokumentu (`RRRR-MM`).",
        schema: YearMonth,
      },
      {
        name: "limit",
        in: "query",
        required: false,
        description: "Liczba rekordów na stronę (1–100, domyślnie 50).",
        schema: PageLimit,
      },
      {
        name: "cursor",
        in: "query",
        required: false,
        description: "Kursor kolejnej strony zwrócony w `meta.nextCursor`.",
        schema: PageCursor,
      },
    ],
    dataSchemaName: "IncomeList",
    dataSchema: IncomeList,
    responseSchemaName: "IncomeListResponse",
    responseDescription: "Strona listy przychodów wraz z kursorem kolejnej strony.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createIncome: {
    method: "POST",
    path: `${API_PREFIX}/incomes`,
    operationId: "createIncome",
    tag: "Incomes",
    summary: "Dodanie przychodu",
    description:
      "Wymaga `fynrafinance.entries.manage` obejmującego jednostkę przychodu. Przychód nie przechodzi akceptacji. " +
      "Dla walut obcych pobiera średni kurs NBP z ostatniego dnia roboczego przed datą dokumentu; przy awarii NBP " +
      "zapisuje przychód z pustym kursem (`needsExchangeRate: true`).",
    auth: "user",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateIncomeInput",
    requestBodySchema: CreateIncomeInput,
    dataSchemaName: "Income",
    dataSchema: Income,
    responseSchemaName: "IncomeResponse",
    responseDescription: "Zapisany przychód.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getIncome: {
    method: "GET",
    path: `${API_PREFIX}/incomes/{id}`,
    operationId: "getIncome",
    tag: "Incomes",
    summary: "Szczegóły przychodu",
    description: "Zwraca przychód z pozycjami i dokumentami. Przychody spoza zasięgu zwracają `404 NOT_FOUND`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [INCOME_ID_PARAM],
    dataSchemaName: "Income",
    dataSchema: Income,
    responseSchemaName: "IncomeResponse",
    responseDescription: "Szczegóły przychodu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateIncome: {
    method: "PATCH",
    path: `${API_PREFIX}/incomes/{id}`,
    operationId: "updateIncome",
    tag: "Incomes",
    summary: "Zmiana przychodu",
    description:
      "Wymaga `fynrafinance.entries.manage` obejmującego obecną i nową jednostkę przychodu. Zmiana waluty albo daty " +
      "dokumentu pobiera kurs NBP na nowo.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [INCOME_ID_PARAM],
    requestBodySchemaName: "UpdateIncomeInput",
    requestBodySchema: UpdateIncomeInput,
    dataSchemaName: "Income",
    dataSchema: Income,
    responseSchemaName: "IncomeResponse",
    responseDescription: "Zaktualizowany przychód.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteIncome: {
    method: "DELETE",
    path: `${API_PREFIX}/incomes/{id}`,
    operationId: "deleteIncome",
    tag: "Incomes",
    summary: "Usunięcie przychodu",
    description:
      "Wymaga `fynrafinance.entries.manage` obejmującego jednostkę przychodu. Usuwa dokumenty z magazynu S3 i zapisuje " +
      "wpis `fynrafinance.income.deleted` w dzienniku MonoriseCore.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [INCOME_ID_PARAM],
    responseDescription: "Przychód został usunięty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  setIncomeExchangeRate: {
    method: "PUT",
    path: `${API_PREFIX}/incomes/{id}/exchange-rate`,
    operationId: "setIncomeExchangeRate",
    tag: "Incomes",
    summary: "Ręczne ustawienie albo zmiana kursu waluty obcej przychodu",
    description:
      "Wymaga `fynrafinance.entries.manage` obejmującego jednostkę przychodu. Przelicza kwoty PLN pozycji; " +
      "przychód w PLN zwraca `422 VALIDATION_FAILED`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [INCOME_ID_PARAM],
    requestBodySchemaName: "SetExchangeRateInput",
    requestBodySchema: SetExchangeRateInput,
    dataSchemaName: "Income",
    dataSchema: Income,
    responseSchemaName: "IncomeResponse",
    responseDescription: "Przychód z zaktualizowanym kursem waluty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  uploadIncomeDocument: {
    method: "POST",
    path: `${API_PREFIX}/incomes/{id}/documents`,
    operationId: "uploadIncomeDocument",
    tag: "IncomeDocuments",
    summary: "Wysłanie dokumentu (zdjęcia lub PDF) do przychodu",
    description:
      "Wymaga `fynrafinance.entries.manage` obejmującego jednostkę przychodu. Weryfikuje bajty magiczne (PNG, JPEG, WebP, HEIC, PDF) oraz limit 25 MB.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    parameters: [INCOME_ID_PARAM],
    requestBodyContentType: "multipart/form-data",
    requestBodyRawSchema: {
      type: "object",
      required: ["file"],
      properties: {
        file: {
          type: "string",
          contentMediaType: "application/octet-stream",
        },
      },
    },
    requestBodyDescription: "Plik dokumentu w polu `file` (maks. 25 MB; PNG, JPEG, WebP, HEIC lub PDF).",
    dataSchemaName: "IncomeDocument",
    dataSchema: IncomeDocument,
    responseSchemaName: "IncomeDocumentResponse",
    responseDescription: "Zapisany dokument przychodu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      409: ["STORAGE_QUOTA_EXCEEDED"],
      413: ["PAYLOAD_TOO_LARGE"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  downloadIncomeDocument: {
    method: "GET",
    path: `${API_PREFIX}/incomes/{id}/documents/{documentId}`,
    operationId: "downloadIncomeDocument",
    tag: "IncomeDocuments",
    summary: "Pobranie zawartości dokumentu przychodu",
    description:
      "Dostępne dla każdej osoby widzącej przychód. Zwraca strumień binarny z nagłówkami `Content-Disposition: attachment` i `X-Content-Type-Options: nosniff`.",
    auth: "user",
    successStatus: 200,
    envelope: false,
    parameters: [INCOME_ID_PARAM, INCOME_DOCUMENT_ID_PARAM],
    binaryResponse: {
      contentTypes: DOCUMENT_CONTENT_TYPES,
      notModifiedDescription: "Dokument nie zmienił się (ETag zgodny z `If-None-Match`).",
    },
    responseDescription: "Binarna zawartość dokumentu przychodu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteIncomeDocument: {
    method: "DELETE",
    path: `${API_PREFIX}/incomes/{id}/documents/{documentId}`,
    operationId: "deleteIncomeDocument",
    tag: "IncomeDocuments",
    summary: "Usunięcie dokumentu z przychodu",
    description: "Wymaga `fynrafinance.entries.manage` obejmującego jednostkę przychodu.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [INCOME_ID_PARAM, INCOME_DOCUMENT_ID_PARAM],
    responseDescription: "Dokument został usunięty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listBudgets: {
    method: "GET",
    path: `${API_PREFIX}/budgets`,
    operationId: "listBudgets",
    tag: "Budgets",
    summary: "Budżety roku z wykonaniem",
    description:
      "Zwraca budżety jednostek objętych zakresem `fynrafinance.budgets.read` lub `fynrafinance.budgets.manage` " +
      "z okresami zaczynającymi się w danym roku. Wykonanie (`spentAmount`) to suma netto PLN wydatków zaakceptowanych " +
      "i rozliczonych z poddrzewa jednostki według daty dokumentu; złożone wydatki są w `pendingAmount`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [
      {
        name: "year",
        in: "query",
        required: true,
        description: "Rok budżetów (2000–2100).",
        schema: BudgetYear,
      },
      {
        name: "period",
        in: "query",
        required: false,
        description: "Filtr po rodzaju okresu: `MONTH`, `QUARTER` albo `YEAR`.",
        schema: BudgetPeriod,
      },
      {
        name: "unitId",
        in: "query",
        required: false,
        description: "Filtr po jednostce firmy (obejmuje również jej poddrzewo jednostek).",
        schema: UuidSchema,
      },
    ],
    dataSchemaName: "BudgetList",
    dataSchema: BudgetList,
    responseSchemaName: "BudgetListResponse",
    responseDescription: "Budżety roku z wykonaniem.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  createBudgets: {
    method: "POST",
    path: `${API_PREFIX}/budgets`,
    operationId: "createBudgets",
    tag: "Budgets",
    summary: "Ustawienie budżetu (albo budżetów na cały rok)",
    description:
      "Wymaga `fynrafinance.budgets.manage` obejmującego jednostkę. Z `wholeYear: true` tworzy tę samą kwotę na każdy " +
      "miesiąc albo kwartał roku. Budżet na ten sam okres, jednostkę i kategorię zwraca `409 CONFLICT`. Po zapisaniu " +
      "sprawdza progi 80% i 100%.",
    auth: "user",
    successStatus: 201,
    envelope: true,
    requestBodySchemaName: "CreateBudgetInput",
    requestBodySchema: CreateBudgetInput,
    dataSchemaName: "BudgetList",
    dataSchema: BudgetList,
    responseSchemaName: "BudgetListResponse",
    responseDescription: "Utworzone budżety.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      409: ["CONFLICT"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getBudget: {
    method: "GET",
    path: `${API_PREFIX}/budgets/{id}`,
    operationId: "getBudget",
    tag: "Budgets",
    summary: "Budżet z wydatkami okresu",
    description:
      "Zwraca budżet z wykonaniem i do 500 wydatków złożonych, zaakceptowanych i rozliczonych w jego okresie. " +
      "Budżety spoza zasięgu zwracają `404 NOT_FOUND`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [BUDGET_ID_PARAM],
    dataSchemaName: "BudgetDetail",
    dataSchema: BudgetDetail,
    responseSchemaName: "BudgetDetailResponse",
    responseDescription: "Budżet z wydatkami okresu.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateBudget: {
    method: "PATCH",
    path: `${API_PREFIX}/budgets/{id}`,
    operationId: "updateBudget",
    tag: "Budgets",
    summary: "Zmiana kwoty albo notatki budżetu",
    description:
      "Wymaga `fynrafinance.budgets.manage` obejmującego jednostkę budżetu. Zmiana kwoty sprawdza progi na nowo: " +
      "próg, którego wykonanie już nie osiąga, wraca do gotowości.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [BUDGET_ID_PARAM],
    requestBodySchemaName: "UpdateBudgetInput",
    requestBodySchema: UpdateBudgetInput,
    dataSchemaName: "Budget",
    dataSchema: Budget,
    responseSchemaName: "BudgetResponse",
    responseDescription: "Zaktualizowany budżet.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  deleteBudget: {
    method: "DELETE",
    path: `${API_PREFIX}/budgets/{id}`,
    operationId: "deleteBudget",
    tag: "Budgets",
    summary: "Usunięcie budżetu",
    description: "Wymaga `fynrafinance.budgets.manage` obejmującego jednostkę budżetu.",
    auth: "user",
    successStatus: 204,
    envelope: false,
    parameters: [BUDGET_ID_PARAM],
    responseDescription: "Budżet został usunięty.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getExpenseBudgetImpact: {
    method: "GET",
    path: `${API_PREFIX}/expenses/{id}/budget-impact`,
    operationId: "getExpenseBudgetImpact",
    tag: "Budgets",
    summary: "Wpływ wydatku na budżety",
    description:
      "Zwraca budżety, do których liczy się wydatek (jednostka wydatku i jednostki nad nią, ta sama kategoria albo " +
      "budżet bez kategorii, okres z datą dokumentu), widoczne dla osoby z `fynrafinance.budgets.read`. Dla wydatku " +
      "złożonego podaje wykonanie po akceptacji. Szkic i wydatek odrzucony zwracają pustą listę.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [EXPENSE_ID_PARAM],
    dataSchemaName: "ExpenseBudgetImpactList",
    dataSchema: ExpenseBudgetImpactList,
    responseSchemaName: "ExpenseBudgetImpactListResponse",
    responseDescription: "Budżety, do których liczy się wydatek.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  listInbox: {
    method: "GET",
    path: `${API_PREFIX}/inbox`,
    operationId: "listInbox",
    tag: "Inbox",
    summary: "Skrzynka zalogowanej osoby",
    description:
      "Zwraca wpisy skrzynki zalogowanej osoby (na razie ostrzeżenia o budżetach) od najnowszych. `status=archived` " +
      "zwraca wpisy zarchiwizowane.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    paginated: true,
    parameters: [
      {
        name: "status",
        in: "query",
        required: false,
        description: "Wpisy aktywne (`active`, domyślnie) albo zarchiwizowane (`archived`).",
        schema: InboxStatus,
      },
      {
        name: "limit",
        in: "query",
        required: false,
        description: "Liczba rekordów na stronę (1–100, domyślnie 50).",
        schema: PageLimit,
      },
      {
        name: "cursor",
        in: "query",
        required: false,
        description: "Kursor kolejnej strony zwrócony w `meta.nextCursor`.",
        schema: PageCursor,
      },
    ],
    dataSchemaName: "InboxList",
    dataSchema: InboxList,
    responseSchemaName: "InboxListResponse",
    responseDescription: "Strona skrzynki wraz z kursorem kolejnej strony.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getInboxSummary: {
    method: "GET",
    path: `${API_PREFIX}/inbox/summary`,
    operationId: "getInboxSummary",
    tag: "Inbox",
    summary: "Liczba nieprzeczytanych wpisów skrzynki",
    description: "Liczy aktywne, nieprzeczytane wpisy skrzynki zalogowanej osoby (dzwonek w aplikacji).",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "InboxSummary",
    dataSchema: InboxSummary,
    responseSchemaName: "InboxSummaryResponse",
    responseDescription: "Liczba nieprzeczytanych wpisów.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateInboxItem: {
    method: "PATCH",
    path: `${API_PREFIX}/inbox/{id}`,
    operationId: "updateInboxItem",
    tag: "Inbox",
    summary: "Oznaczenie wpisu skrzynki jako przeczytanego albo zarchiwizowanego",
    description: "Dostępne wyłącznie dla adresata wpisu; cudze wpisy zwracają `404 NOT_FOUND`.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: [INBOX_ITEM_ID_PARAM],
    requestBodySchemaName: "UpdateInboxItemInput",
    requestBodySchema: UpdateInboxItemInput,
    dataSchemaName: "InboxItem",
    dataSchema: InboxItem,
    responseSchemaName: "InboxItemResponse",
    responseDescription: "Zaktualizowany wpis skrzynki.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED"],
      404: ["NOT_FOUND"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  markAllInboxRead: {
    method: "POST",
    path: `${API_PREFIX}/inbox/read-all`,
    operationId: "markAllInboxRead",
    tag: "Inbox",
    summary: "Oznaczenie całej skrzynki jako przeczytanej",
    description: "Oznacza wszystkie nieprzeczytane wpisy skrzynki zalogowanej osoby jako przeczytane.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "InboxSummary",
    dataSchema: InboxSummary,
    responseSchemaName: "InboxSummaryResponse",
    responseDescription: "Liczba nieprzeczytanych wpisów po zmianie (0).",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  getReportSummary: {
    method: "GET",
    path: `${API_PREFIX}/reports/summary`,
    operationId: "getReportSummary",
    tag: "Reports",
    summary: "Przychody, koszty i wynik okresu",
    description:
      "Sumy netto PLN według daty dokumentu w jednostkach objętych `fynrafinance.reports.read`: koszty to wydatki " +
      "zaakceptowane i rozliczone, złożone wydatki są w `pendingCostAmount`, przychody to wszystkie przychody. " +
      "Pozycje w walucie obcej bez kursu nie wliczają się do sum (`missingRateCount`). Jednostki mają sumy własne " +
      "i razem z zespołami.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: REPORT_QUERY_PARAMS,
    dataSchemaName: "ReportSummary",
    dataSchema: ReportSummary,
    responseSchemaName: "ReportSummaryResponse",
    responseDescription: "Zestawienie okresu według jednostek, kategorii i miesięcy.",
    errors: REPORT_ERRORS,
  },
  downloadReportSummaryCsv: {
    method: "GET",
    path: `${API_PREFIX}/reports/summary.csv`,
    operationId: "downloadReportSummaryCsv",
    tag: "Reports",
    summary: "Zestawienie okresu w pliku CSV",
    description:
      "Te same sumy co `getReportSummary` w jednym płaskim pliku CSV dla polskiego Excela (UTF-8 z BOM, średnik, " +
      "przecinek w kwotach): rodzaj, jednostka, kategoria, miesiąc, netto PLN i liczba pozycji bez kursu.",
    auth: "user",
    successStatus: 200,
    envelope: false,
    parameters: REPORT_QUERY_PARAMS,
    binaryResponse: { contentTypes: ["text/csv"] },
    responseDescription: "Plik CSV z zestawieniem.",
    errors: REPORT_ERRORS,
  },
  getLaborCostReport: {
    method: "GET",
    path: `${API_PREFIX}/reports/labor-costs`,
    operationId: "getLaborCostReport",
    tag: "Reports",
    summary: "Koszty pracy, wynik po kosztach pracy i rentowność projektów",
    description:
      "Wymaga `fynrafinance.labor_costs.read` i `fynrafinance.reports.read` w zakresie całej firmy (`ORGANIZATION`). " +
      "Łączy przychody i wydatki z sumami kosztów pracy z HiraHR, każdą co najmniej trzech osób. Wydatki z kategorii " +
      "oznaczonych jako koszty pracy pomija w miesiącach z sumami z HiraHR (`skippedCostAmount`). Projekty są " +
      "tylko w zestawieniu całej firmy.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    parameters: REPORT_QUERY_PARAMS,
    dataSchemaName: "LaborCostReport",
    dataSchema: LaborCostReport,
    responseSchemaName: "LaborCostReportResponse",
    responseDescription: "Koszty pracy według miesięcy, jednostek i projektów.",
    errors: REPORT_ERRORS,
  },
  exportAccountingMonth: {
    method: "GET",
    path: `${API_PREFIX}/exports/accounting`,
    operationId: "exportAccountingMonth",
    tag: "Exports",
    summary: "Eksport miesiąca dla biura rachunkowego",
    description:
      "Wymaga `fynrafinance.entries.manage`. Zwraca strumieniowo plik ZIP z `wydatki.csv` (wydatki zaakceptowane " +
      "i rozliczone albo tylko rozliczone), `przychody.csv` i folderem `dokumenty`, według daty dokumentu w miesiącu. " +
      "Najwyżej 2000 dokumentów i 2 GB; większy eksport kończy się `422` z prośbą o wybór jednostki. Każdy eksport " +
      "zostawia wpis w dzienniku Core.",
    auth: "user",
    successStatus: 200,
    envelope: false,
    parameters: [
      {
        name: "month",
        in: "query",
        required: true,
        description: "Miesiąc daty dokumentu (`RRRR-MM`).",
        schema: AccountingExportQuery.shape.month,
      },
      {
        name: "unitId",
        in: "query",
        required: false,
        description: "Jednostka firmy razem z jej poddrzewem; bez niej cały zakres `fynrafinance.entries.manage`.",
        schema: UuidSchema,
      },
      {
        name: "settledOnly",
        in: "query",
        required: false,
        description: "`true`: tylko rozliczone wydatki; domyślnie zaakceptowane i rozliczone.",
        schema: BooleanStringParamSchema,
      },
    ],
    binaryResponse: { contentTypes: ["application/zip"] },
    responseDescription: "Plik ZIP z plikami CSV i dokumentami.",
    errors: REPORT_ERRORS,
  },
  getCompanySettings: {
    method: "GET",
    path: `${API_PREFIX}/settings`,
    operationId: "getCompanySettings",
    tag: "Settings",
    summary: "Ustawienia firmy",
    description:
      "Wymaga `fynrafinance.settings.manage` w zakresie całej firmy (`ORGANIZATION`). Firma, która niczego nie " +
      "zmieniała, dostaje ustawienia domyślne.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    dataSchemaName: "CompanySettings",
    dataSchema: CompanySettings,
    responseSchemaName: "CompanySettingsResponse",
    responseDescription: "Ustawienia firmy.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
  updateCompanySettings: {
    method: "PATCH",
    path: `${API_PREFIX}/settings`,
    operationId: "updateCompanySettings",
    tag: "Settings",
    summary: "Zmiana ustawień firmy",
    description:
      "Wymaga `fynrafinance.settings.manage` w zakresie całej firmy (`ORGANIZATION`). `monoriseInvoices` mówi, czy " +
      "faktury za Monorise mają same stawać się wydatkami (ADR-0127). Dotyczy następnych faktur.",
    auth: "user",
    successStatus: 200,
    envelope: true,
    requestBodySchemaName: "UpdateCompanySettingsInput",
    requestBodySchema: UpdateCompanySettingsInput,
    dataSchemaName: "CompanySettings",
    dataSchema: CompanySettings,
    responseSchemaName: "CompanySettingsResponse",
    responseDescription: "Ustawienia firmy po zmianie.",
    errors: {
      401: ["UNAUTHENTICATED"],
      403: ["PRODUCT_ACCESS_REQUIRED", "PERMISSION_DENIED"],
      422: ["VALIDATION_FAILED"],
      500: ["INTERNAL_ERROR"],
      503: ["INTERNAL_ERROR"],
    },
  },
} as const satisfies Record<string, RouteDefinition>;

export const ROUTE_LIST: readonly RouteDefinition[] = Object.values(ROUTES);

/**
 * Trasy dla operatora w trybie wsparcia (ADR-0119). To lista dozwolonych, a nie całe `ROUTE_LIST`: pliki dokumentów,
 * eksporty i skrzynka zostają zamknięte, a nowa trasa nie może się dla niego otworzyć przez przeoczenie.
 */
export const SUPPORT_ROUTES: readonly RouteDefinition[] = [
  ROUTES.getMe,
  ROUTES.listUnits,
  ROUTES.listExpenseCategories,
  ROUTES.listExpenses,
  ROUTES.getExpense,
  ROUTES.getExpenseBudgetImpact,
  ROUTES.listIncomeCategories,
  ROUTES.listIncomes,
  ROUTES.getIncome,
  ROUTES.listBudgets,
  ROUTES.getBudget,
  ROUTES.getReportSummary,
];
