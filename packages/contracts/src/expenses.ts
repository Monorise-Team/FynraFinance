/**
 * Kontrakty jednostek, kategorii, wydatków, dokumentów i kursów walut FynraFinance (etap 1b i 1c).
 * Wszystkie kwoty wyrażone są w najmniejszej jednostce waluty (grosze/centy) jako liczby całkowite.
 */
import { z } from "zod";
import { PageCursor, PageLimit } from "./pagination.js";
import { ProjectRef } from "./projects.js";

/** Maksymalna kwota w najmniejszej jednostce waluty (poniżej 10^14 groszy, bezpieczna dla `number`). */
export const MAX_EXPENSE_AMOUNT = 99_999_999_999_999;

/** Maksymalny rozmiar dokumentu wydatku w bajtach (25 MB). */
export const MAX_DOCUMENT_BYTES = 26_214_400;

export const SUPPORTED_CURRENCIES = ["PLN", "EUR", "USD", "GBP", "CHF", "CZK", "SEK", "NOK", "DKK"] as const;
export const Currency = z.enum(SUPPORTED_CURRENCIES);
export type Currency = (typeof SUPPORTED_CURRENCIES)[number];

export const VAT_RATES = ["23", "8", "5", "0", "zw", "np", "oo"] as const;
export const VatRate = z.enum(VAT_RATES);
export type VatRate = (typeof VAT_RATES)[number];

export const EXPENSE_STATUSES = ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "SETTLED"] as const;
export const ExpenseStatus = z.enum(EXPENSE_STATUSES);
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

/** Skąd jest wydatek: dodała go osoba albo serwer z faktury za Monorise (ADR-0127). */
export const EXPENSE_SOURCES = ["PERSON", "MONORISE"] as const;
export const ExpenseSource = z.enum(EXPENSE_SOURCES);
export type ExpenseSource = (typeof EXPENSE_SOURCES)[number];

/** Autor wydatku z faktury za Monorise i jego wpisów w historii, gdy działał serwer, a nie osoba (ADR-0127). */
export const MONORISE_AUTHOR_NAME = "Monorise";

export const EXCHANGE_RATE_SOURCES = ["NBP", "MANUAL"] as const;
export const ExchangeRateSource = z.enum(EXCHANGE_RATE_SOURCES);
export type ExchangeRateSource = (typeof EXCHANGE_RATE_SOURCES)[number];

export const EXPENSE_EVENT_TYPES = [
  "CREATED",
  "SUBMITTED",
  "WITHDRAWN",
  "APPROVED",
  "REJECTED",
  "SETTLED",
  "RATE_CHANGED",
] as const;
export const ExpenseEventType = z.enum(EXPENSE_EVENT_TYPES);
export type ExpenseEventType = (typeof EXPENSE_EVENT_TYPES)[number];

export const DOCUMENT_CONTENT_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/heic",
  "application/pdf",
] as const;
export const DocumentContentType = z.enum(DOCUMENT_CONTENT_TYPES);
export type DocumentContentType = (typeof DOCUMENT_CONTENT_TYPES)[number];

export const EXPENSE_SCOPES = ["mine", "all"] as const;
export const ExpenseScope = z.enum(EXPENSE_SCOPES);
export type ExpenseScope = (typeof EXPENSE_SCOPES)[number];

export const DateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Data musi mieć format RRRR-MM-DD")
  .refine((value) => {
    const [year, month, day] = value.split("-").map(Number);
    if (year === undefined || month === undefined || day === undefined) return false;
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  }, "Niepoprawna data kalendarzowa");
export type DateOnly = z.infer<typeof DateOnly>;

const KSEF_NUMBER_PATTERN = /^(\d{10}-\d{8}-[0-9A-F]{6})-?([0-9A-F]{6}-[0-9A-F]{2})$/;

/**
 * Numer KSeF, np. `1234563218-20261225-0A1B2C3D4E5F-7A`. Odstępy i małe litery poprawiamy sami, a starszy zapis
 * z dodatkowym myślnikiem w środku zamieniamy na obecny, żeby jeden numer zawsze wyglądał tak samo.
 */
export const KsefNumber = z
  .string()
  .max(60, "Numer KSeF jest za długi")
  .transform((value) => value.replace(/\s+/g, "").toUpperCase())
  .refine(
    (value) => KSEF_NUMBER_PATTERN.test(value),
    "Numer KSeF ma postać 1234567890-20261225-0A1B2C3D4E5F-7A (przepisz go z faktury)",
  )
  .transform((value) => value.replace(KSEF_NUMBER_PATTERN, "$1$2"));
export type KsefNumber = z.infer<typeof KsefNumber>;

export const YearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Miesiąc musi mieć format RRRR-MM");
export type YearMonth = z.infer<typeof YearMonth>;

// ── Jednostki firmy (z MonoriseCore) ─────────────────────────────────────────

export const Unit = z.object({
  id: z.uuid(),
  name: z.string(),
  type: z.string(),
  parentId: z.uuid().nullable(),
});
export type Unit = z.infer<typeof Unit>;

export const UnitsDirectory = z.object({
  units: z.array(Unit),
  myUnitIds: z.array(z.uuid()),
});
export type UnitsDirectory = z.infer<typeof UnitsDirectory>;

// ── Kategorie wydatków ───────────────────────────────────────────────────────

export const ExpenseCategory = z.object({
  id: z.uuid(),
  name: z.string(),
  active: z.boolean(),
  position: z.number().int(),
  /**
   * Koszty pracy wpisywane jako wydatki, np. lista płac. Wynik po kosztach pracy pomija je w miesiącach z sumami
   * z HiraHR, żeby nie liczyć ich dwa razy (ADR-0128).
   */
  laborCost: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ExpenseCategory = z.infer<typeof ExpenseCategory>;

export const ExpenseCategoriesList = z.array(ExpenseCategory);
export type ExpenseCategoriesList = z.infer<typeof ExpenseCategoriesList>;

export const ExpenseCategoriesQuery = z.object({
  includeInactive: z.enum(["true", "false"]).optional(),
});
export type ExpenseCategoriesQuery = z.infer<typeof ExpenseCategoriesQuery>;

export const CreateExpenseCategoryInput = z.object({
  name: z.string().trim().min(1, "Podaj nazwę kategorii").max(80, "Nazwa może mieć maksymalnie 80 znaków"),
  position: z.number().int().min(0).max(10_000).optional(),
  laborCost: z.boolean().optional(),
});
export type CreateExpenseCategoryInput = z.infer<typeof CreateExpenseCategoryInput>;

export const UpdateExpenseCategoryInput = z
  .object({
    name: z.string().trim().min(1, "Podaj nazwę kategorii").max(80, "Nazwa może mieć maksymalnie 80 znaków").optional(),
    active: z.boolean().optional(),
    position: z.number().int().min(0).max(10_000).optional(),
    laborCost: z.boolean().optional(),
  })
  .refine(
    (value) => Object.values(value).some((entry) => entry !== undefined),
    "Podaj co najmniej jedno pole do zmiany",
  );
export type UpdateExpenseCategoryInput = z.infer<typeof UpdateExpenseCategoryInput>;

// ── Wydatki, pozycje, dokumenty i historia ───────────────────────────────────

/** Kwoty ujemne ma tylko korekta faktury za Monorise (`correction`, ADR-0127), a zerowe tylko taka faktura. */
export const ExpenseLine = z.object({
  id: z.uuid(),
  position: z.number().int().min(1).max(100),
  description: z.string().nullable(),
  netAmount: z.number().int(),
  vatRate: VatRate,
  vatAmount: z.number().int(),
  grossAmount: z.number().int(),
  netAmountPln: z.number().int().nullable(),
  vatAmountPln: z.number().int().nullable(),
  grossAmountPln: z.number().int().nullable(),
});
export type ExpenseLine = z.infer<typeof ExpenseLine>;

export const ExpenseLineInput = z.object({
  description: z.string().trim().max(200, "Opis pozycji może mieć maksymalnie 200 znaków").nullable().optional(),
  netAmount: z.number().int().min(0).max(MAX_EXPENSE_AMOUNT),
  vatRate: VatRate,
  vatAmount: z.number().int().min(0).max(MAX_EXPENSE_AMOUNT).optional(),
});
export type ExpenseLineInput = z.infer<typeof ExpenseLineInput>;

export const ExpenseDocument = z.object({
  id: z.uuid(),
  expenseId: z.uuid(),
  fileName: z.string(),
  contentType: DocumentContentType,
  sizeBytes: z.number().int().positive(),
  sha256: z.string(),
  /** `null` przy PDF faktury za Monorise, który dodał serwer. */
  uploadedByAccountId: z.uuid().nullable(),
  createdAt: z.string(),
  downloadUrl: z.string(),
});
export type ExpenseDocument = z.infer<typeof ExpenseDocument>;

export const ExpenseEvent = z.object({
  id: z.uuid(),
  /** `null`, gdy fakturę za Monorise dodał albo złożył serwer (`actorName` to wtedy „Monorise”). */
  actorAccountId: z.uuid().nullable(),
  actorName: z.string().nullable(),
  type: ExpenseEventType,
  note: z.string().nullable(),
  createdAt: z.string(),
});
export type ExpenseEvent = z.infer<typeof ExpenseEvent>;

export const ExpenseListItem = z.object({
  id: z.uuid(),
  source: ExpenseSource,
  /** Autor; `null` tylko przy fakturze za Monorise (`source: "MONORISE"`, `authorName` to wtedy „Monorise”). */
  accountId: z.uuid().nullable(),
  employeeId: z.uuid().nullable(),
  authorName: z.string().nullable(),
  unitId: z.uuid().nullable(),
  unitName: z.string().nullable(),
  categoryId: z.uuid().nullable(),
  categoryName: z.string().nullable(),
  merchantName: z.string().nullable(),
  merchantTaxId: z.string().nullable(),
  documentNumber: z.string().nullable(),
  documentDate: DateOnly.nullable(),
  /** Numer KSeF; w firmie ma go najwyżej jeden złożony wydatek. */
  ksefNumber: z.string().nullable(),
  /** Korekta faktury za Monorise: kwoty są różnicą i mogą być ujemne. */
  correction: z.boolean(),
  /** W firmie jest inny wydatek z tym samym NIP i numerem dokumentu, a któremuś z nich brakuje numeru KSeF. */
  possibleDuplicate: z.boolean(),
  description: z.string().nullable(),
  currency: Currency,
  exchangeRate: z.string().nullable(),
  exchangeRateDate: DateOnly.nullable(),
  exchangeRateTable: z.string().nullable(),
  exchangeRateSource: ExchangeRateSource.nullable(),
  needsExchangeRate: z.boolean(),
  status: ExpenseStatus,
  netAmount: z.number().int().nullable(),
  vatAmount: z.number().int().nullable(),
  grossAmount: z.number().int().nullable(),
  netAmountPln: z.number().int().nullable(),
  vatAmountPln: z.number().int().nullable(),
  grossAmountPln: z.number().int().nullable(),
  documentsCount: z.number().int().min(0),
  submittedAt: z.string().nullable(),
  decidedByAccountId: z.uuid().nullable(),
  decidedAt: z.string().nullable(),
  rejectionReason: z.string().nullable(),
  settledByAccountId: z.uuid().nullable(),
  settledAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  canEdit: z.boolean(),
  canSubmit: z.boolean(),
  canWithdraw: z.boolean(),
  canDelete: z.boolean(),
  canApprove: z.boolean(),
  canReject: z.boolean(),
  canSettle: z.boolean(),
  canChangeRate: z.boolean(),
});
export type ExpenseListItem = z.infer<typeof ExpenseListItem>;

export const ExpenseList = z.array(ExpenseListItem);
export type ExpenseList = z.infer<typeof ExpenseList>;

/** Inny wydatek firmy, do którego prowadzi odnośnik w szczegółach. Zawsze taki, który zalogowana osoba może otworzyć. */
export const RelatedExpense = z.object({
  id: z.uuid(),
  source: ExpenseSource,
  authorName: z.string().nullable(),
  documentNumber: z.string().nullable(),
  documentDate: DateOnly.nullable(),
  currency: Currency,
  grossAmount: z.number().int().nullable(),
  status: ExpenseStatus,
});
export type RelatedExpense = z.infer<typeof RelatedExpense>;

export const Expense = ExpenseListItem.extend({
  /** Projekt z KivoTasks; `null` także wtedy, gdy zalogowana osoba nie może zobaczyć projektu (ADR-0128). */
  project: ProjectRef.nullable(),
  /** Czy osoba może wybrać projekt: `entries.manage` w jednostce złożonego wydatku. */
  canSetProject: z.boolean(),
  /** Wydatki z fakturami, które poprawia ta korekta. */
  corrects: z.array(RelatedExpense),
  /** Korekty tej faktury. */
  corrections: z.array(RelatedExpense),
  /** Wydatki, przez które ten jest oznaczony jako możliwy duplikat. */
  duplicates: z.array(RelatedExpense),
  lines: z.array(ExpenseLine),
  documents: z.array(ExpenseDocument),
  events: z.array(ExpenseEvent),
  /** Ostatni dzień przechowywania dokumentów (31 grudnia szóstego roku po roku dokumentu); bez daty `null`. */
  retainUntil: DateOnly.nullable(),
});
export type Expense = z.infer<typeof Expense>;

export const CreateExpenseInput = z.object({
  unitId: z.uuid().nullable().optional(),
  categoryId: z.uuid().nullable().optional(),
  merchantName: z.string().trim().max(200, "Nazwa kontrahenta może mieć maksymalnie 200 znaków").nullable().optional(),
  merchantTaxId: z.string().trim().max(40, "NIP może mieć maksymalnie 40 znaków").nullable().optional(),
  documentNumber: z.string().trim().max(100, "Numer dokumentu może mieć maksymalnie 100 znaków").nullable().optional(),
  documentDate: DateOnly.nullable().optional(),
  ksefNumber: KsefNumber.nullable().optional(),
  description: z.string().trim().max(1000, "Opis może mieć maksymalnie 1000 znaków").nullable().optional(),
  currency: Currency.default("PLN"),
  lines: z.array(ExpenseLineInput).max(1, "Wydatek może mieć najwyżej jedną pozycję").optional(),
});
export type CreateExpenseInput = z.input<typeof CreateExpenseInput>;

/** Przy fakturze za Monorise zmienić można tylko `unitId` i `categoryId` (ADR-0127). */
export const UpdateExpenseInput = z
  .object({
    unitId: z.uuid().nullable().optional(),
    categoryId: z.uuid().nullable().optional(),
    merchantName: z
      .string()
      .trim()
      .max(200, "Nazwa kontrahenta może mieć maksymalnie 200 znaków")
      .nullable()
      .optional(),
    merchantTaxId: z.string().trim().max(40, "NIP może mieć maksymalnie 40 znaków").nullable().optional(),
    documentNumber: z
      .string()
      .trim()
      .max(100, "Numer dokumentu może mieć maksymalnie 100 znaków")
      .nullable()
      .optional(),
    documentDate: DateOnly.nullable().optional(),
    ksefNumber: KsefNumber.nullable().optional(),
    description: z.string().trim().max(1000, "Opis może mieć maksymalnie 1000 znaków").nullable().optional(),
    currency: Currency.optional(),
    lines: z.array(ExpenseLineInput).max(1, "Wydatek może mieć najwyżej jedną pozycję").optional(),
  })
  .refine(
    (value) => Object.values(value).some((entry) => entry !== undefined),
    "Podaj co najmniej jedno pole do zmiany",
  );
export type UpdateExpenseInput = z.input<typeof UpdateExpenseInput>;

export const RejectExpenseInput = z.object({
  reason: z.string().trim().min(1, "Podaj powód odrzucenia").max(500, "Powód może mieć maksymalnie 500 znaków"),
});
export type RejectExpenseInput = z.infer<typeof RejectExpenseInput>;

export const SetExchangeRateInput = z.object({
  rate: z
    .union([
      z
        .string()
        .trim()
        .regex(/^\d{1,6}(\.\d{1,8})?$/, "Kurs musi być dodatnią liczbą (maks. 8 miejsc po przecinku)"),
      z.number().positive("Kurs musi być większy od zera").finite("Kurs musi być skończoną liczbą"),
    ])
    .refine((value) => {
      const numeric = typeof value === "number" ? value : Number(value);
      return Number.isFinite(numeric) && numeric > 0 && numeric < 1_000_000;
    }, "Kurs musi być dodatnią liczbą mniejszą niż 1 000 000"),
  date: DateOnly,
});
export type SetExchangeRateInput = z.infer<typeof SetExchangeRateInput>;

export const ExpenseListQuery = z.object({
  scope: ExpenseScope.default("mine"),
  status: ExpenseStatus.optional(),
  unitId: z.uuid().optional(),
  categoryId: z.uuid().optional(),
  accountId: z.uuid().optional(),
  /** Tylko faktury za Monorise, które czekają na jednostkę i kategorię albo wróciły po odrzuceniu (ADR-0127). */
  toComplete: z.enum(["true", "false"]).optional(),
  month: YearMonth.optional(),
  limit: PageLimit,
  cursor: PageCursor.optional(),
});
export type ExpenseListQuery = z.input<typeof ExpenseListQuery>;
