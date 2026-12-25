/**
 * Kontrakty przychodów FynraFinance (etap 2b, ADR-0111): kategorie przychodów, przychody z pozycją VAT,
 * dokumenty i kurs waluty. Przychody nie mają akceptacji: wpisuje je osoba z `entries.manage`, a widzą
 * osoby z `reports.read` albo `entries.manage` w jednostce. Kwoty w groszach (liczby całkowite).
 */
import { z } from "zod";
import {
  Currency,
  DateOnly,
  DocumentContentType,
  ExchangeRateSource,
  ExpenseLine,
  ExpenseLineInput,
  YearMonth,
} from "./expenses.js";
import { PageCursor, PageLimit } from "./pagination.js";
import { ProjectRef } from "./projects.js";

const CATEGORY_NAME = z
  .string()
  .trim()
  .min(1, "Podaj nazwę kategorii")
  .max(80, "Nazwa może mieć maksymalnie 80 znaków");
const CATEGORY_POSITION = z.number().int().min(0).max(10_000);

// ── Kategorie przychodów ─────────────────────────────────────────────────────

export const IncomeCategory = z.object({
  id: z.uuid(),
  name: z.string(),
  active: z.boolean(),
  position: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type IncomeCategory = z.infer<typeof IncomeCategory>;

export const IncomeCategoriesList = z.array(IncomeCategory);
export type IncomeCategoriesList = z.infer<typeof IncomeCategoriesList>;

export const IncomeCategoriesQuery = z.object({
  includeInactive: z.enum(["true", "false"]).optional(),
});
export type IncomeCategoriesQuery = z.infer<typeof IncomeCategoriesQuery>;

export const CreateIncomeCategoryInput = z.object({
  name: CATEGORY_NAME,
  position: CATEGORY_POSITION.optional(),
});
export type CreateIncomeCategoryInput = z.infer<typeof CreateIncomeCategoryInput>;

export const UpdateIncomeCategoryInput = z
  .object({
    name: CATEGORY_NAME.optional(),
    active: z.boolean().optional(),
    position: CATEGORY_POSITION.optional(),
  })
  .refine(
    (value) => value.name !== undefined || value.active !== undefined || value.position !== undefined,
    "Podaj co najmniej jedno pole do zmiany",
  );
export type UpdateIncomeCategoryInput = z.infer<typeof UpdateIncomeCategoryInput>;

// ── Przychody ────────────────────────────────────────────────────────────────

/** Pozycja przychodu: netto, stawka VAT, VAT i brutto w walucie dokumentu oraz w PLN (po kursie). */
export const IncomeLine = ExpenseLine.extend({});
export type IncomeLine = z.infer<typeof IncomeLine>;

export const IncomeLineInput = ExpenseLineInput.extend({});
export type IncomeLineInput = z.infer<typeof IncomeLineInput>;

export const IncomeDocument = z.object({
  id: z.uuid(),
  incomeId: z.uuid(),
  fileName: z.string(),
  contentType: DocumentContentType,
  sizeBytes: z.number().int().positive(),
  sha256: z.string(),
  uploadedByAccountId: z.uuid(),
  createdAt: z.string(),
  downloadUrl: z.string(),
});
export type IncomeDocument = z.infer<typeof IncomeDocument>;

export const IncomeListItem = z.object({
  id: z.uuid(),
  unitId: z.uuid(),
  unitName: z.string().nullable(),
  categoryId: z.uuid(),
  categoryName: z.string(),
  customerName: z.string(),
  customerTaxId: z.string().nullable(),
  documentNumber: z.string().nullable(),
  documentDate: DateOnly,
  description: z.string().nullable(),
  currency: Currency,
  exchangeRate: z.string().nullable(),
  exchangeRateDate: DateOnly.nullable(),
  exchangeRateTable: z.string().nullable(),
  exchangeRateSource: ExchangeRateSource.nullable(),
  needsExchangeRate: z.boolean(),
  netAmount: z.number().int().min(0),
  vatAmount: z.number().int().min(0),
  grossAmount: z.number().int().min(0),
  netAmountPln: z.number().int().min(0).nullable(),
  vatAmountPln: z.number().int().min(0).nullable(),
  grossAmountPln: z.number().int().min(0).nullable(),
  documentsCount: z.number().int().min(0),
  createdByAccountId: z.uuid(),
  createdByName: z.string().nullable(),
  updatedByAccountId: z.uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
  canEdit: z.boolean(),
  canDelete: z.boolean(),
  canChangeRate: z.boolean(),
});
export type IncomeListItem = z.infer<typeof IncomeListItem>;

export const IncomeList = z.array(IncomeListItem);
export type IncomeList = z.infer<typeof IncomeList>;

export const Income = IncomeListItem.extend({
  /** Projekt z KivoTasks; `null` także wtedy, gdy zalogowana osoba nie może zobaczyć projektu (ADR-0128). */
  project: ProjectRef.nullable(),
  lines: z.array(IncomeLine),
  documents: z.array(IncomeDocument),
  /** Ostatni dzień przechowywania dokumentów (31 grudnia szóstego roku po roku dokumentu). */
  retainUntil: DateOnly,
});
export type Income = z.infer<typeof Income>;

const CUSTOMER_NAME = z
  .string()
  .trim()
  .min(1, "Podaj klienta")
  .max(200, "Nazwa klienta może mieć maksymalnie 200 znaków");
const CUSTOMER_TAX_ID = z.string().trim().max(40, "NIP może mieć maksymalnie 40 znaków").nullable();
const DOCUMENT_NUMBER = z.string().trim().max(100, "Numer dokumentu może mieć maksymalnie 100 znaków").nullable();
const DESCRIPTION = z.string().trim().max(1000, "Opis może mieć maksymalnie 1000 znaków").nullable();
const INCOME_LINES = z
  .array(IncomeLineInput)
  .min(1, "Dodaj pozycję przychodu")
  .max(1, "Przychód może mieć najwyżej jedną pozycję");

export const CreateIncomeInput = z.object({
  unitId: z.uuid(),
  categoryId: z.uuid(),
  projectId: z.uuid().nullable().optional(),
  customerName: CUSTOMER_NAME,
  customerTaxId: CUSTOMER_TAX_ID.optional(),
  documentNumber: DOCUMENT_NUMBER.optional(),
  documentDate: DateOnly,
  description: DESCRIPTION.optional(),
  currency: Currency.default("PLN"),
  lines: INCOME_LINES,
});
export type CreateIncomeInput = z.input<typeof CreateIncomeInput>;

export const UpdateIncomeInput = z
  .object({
    unitId: z.uuid().optional(),
    categoryId: z.uuid().optional(),
    /** Projekt z KivoTasks; `null` usuwa przypisanie. */
    projectId: z.uuid().nullable().optional(),
    customerName: CUSTOMER_NAME.optional(),
    customerTaxId: CUSTOMER_TAX_ID.optional(),
    documentNumber: DOCUMENT_NUMBER.optional(),
    documentDate: DateOnly.optional(),
    description: DESCRIPTION.optional(),
    currency: Currency.optional(),
    lines: INCOME_LINES.optional(),
  })
  .refine(
    (value) => Object.values(value).some((entry) => entry !== undefined),
    "Podaj co najmniej jedno pole do zmiany",
  );
export type UpdateIncomeInput = z.infer<typeof UpdateIncomeInput>;

export const IncomeListQuery = z.object({
  unitId: z.uuid().optional(),
  categoryId: z.uuid().optional(),
  month: YearMonth.optional(),
  limit: PageLimit,
  cursor: PageCursor.optional(),
});
export type IncomeListQuery = z.input<typeof IncomeListQuery>;
