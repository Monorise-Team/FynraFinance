/**
 * Katalog ścieżek API FynraFinance (`/api/v1/*`): jedno źródło prawdy dla generatora OpenAPI 3.1
 * (`openapi.ts`) i testów zgodności z kontraktem produktu (ADR-0044, ADR-0046).
 *
 * Moduł celowo nie importuje `server-only` i używa wyłącznie składni usuwalnej typów TypeScript,
 * dzięki czemu Node 24 uruchamia generator OpenAPI bez dodatkowego kompilatora.
 */
import {
  API_PREFIX,
  CreateExpenseCategoryInput,
  CreateExpenseInput,
  DOCUMENT_CONTENT_TYPES,
  Expense,
  ExpenseCategoriesList,
  ExpenseCategory,
  ExpenseDocument,
  ExpenseList,
  ExpenseScope,
  ExpenseStatus,
  Health,
  Me,
  PageCursor,
  PageLimit,
  RejectExpenseInput,
  SetExchangeRateInput,
  UnitsDirectory,
  UpdateExpenseCategoryInput,
  UpdateExpenseInput,
  YearMonth,
  type ErrorCode,
} from "@fynrafinance/contracts";
import { z } from "zod";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type RouteTag = "System" | "Session" | "Units" | "ExpenseCategories" | "Expenses" | "ExpenseDocuments";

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
  { name: "ExpenseCategories", description: "Kategorie wydatków firmy." },
  { name: "Expenses", description: "Wydatki, obieg akceptacji, rozliczenia i kursy walut." },
  { name: "ExpenseDocuments", description: "Dokumenty (faktury i paragony) przypisane do wydatków." },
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
      "Zwraca profil osoby i firmy pobrany z MonoriseCore (`GET /core/v1/me`) oraz pole `capabilities` wyliczone " +
      "z migawki uprawnień produktu `fynrafinance`. Dostępne wyłącznie przez sesję BFF przeglądarki (ciasteczko); " +
      "wywołania z tokenem Bearer otrzymują `403 PERMISSION_DENIED`, bo profil osoby i firmy pobierają bezpośrednio z Core API.",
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
      "innych osób (poza szkicami) z jednostek objętych zakresem `expenses.read`, `expenses.approve` lub `entries.manage`.",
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
      409: ["CONFLICT"],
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
} as const satisfies Record<string, RouteDefinition>;

export const ROUTE_LIST: readonly RouteDefinition[] = Object.values(ROUTES);
