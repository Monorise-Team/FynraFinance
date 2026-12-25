/**
 * Kontrakt API FynraFinance (`https://fynra.monorise.studio/api/v1`): schematy i typy wspólne dla serwera
 * i przeglądarki. Format odpowiedzi jak w standardzie API Monorise: `{ data, meta, error }`.
 */
import { z } from "zod";

export { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT, PageCursor, PageLimit } from "./pagination.js";
export const API_PREFIX = "/api/v1";

// ── Odpowiedzi, błędy i stronicowanie ───────────────────────────────────────

export const ERROR_CODES = [
  "UNAUTHENTICATED",
  "PERMISSION_DENIED",
  "PRODUCT_ACCESS_REQUIRED",
  "NOT_FOUND",
  "VALIDATION_FAILED",
  "CONFLICT",
  "SELF_APPROVAL_FORBIDDEN",
  "CATEGORY_IN_USE",
  "EXCHANGE_RATE_REQUIRED",
  "PAYLOAD_TOO_LARGE",
  "STORAGE_QUOTA_EXCEEDED",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
] as const;
export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ApiErrorDetail = z.object({
  field: z.string().optional(),
  message: z.string(),
});
export type ApiErrorDetail = z.infer<typeof ApiErrorDetail>;

export const ApiErrorBody = z.object({
  code: ErrorCode,
  message: z.string(),
  details: z.array(ApiErrorDetail),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;

export const ApiMeta = z.object({
  requestId: z.string(),
});
export type ApiMeta = z.infer<typeof ApiMeta>;

export const ApiListMeta = ApiMeta.extend({
  nextCursor: z.string().nullable(),
});
export type ApiListMeta = z.infer<typeof ApiListMeta>;

/** Koperta udanej odpowiedzi API FynraFinance: `{ data, meta, error: null }` (ADR-0044). */
export function apiSuccessSchema<T extends z.ZodType>(data: T) {
  return z.object({
    data,
    meta: ApiMeta,
    error: z.null(),
  });
}

/** Koperta udanej odpowiedzi listy ze stronicowaniem kursorowym (`meta.nextCursor`). */
export function apiListSuccessSchema<T extends z.ZodType>(data: T) {
  return z.object({
    data,
    meta: ApiListMeta,
    error: z.null(),
  });
}

/** Koperta odpowiedzi błędu API FynraFinance: `{ data: null, meta, error }` (ADR-0044). */
export function apiErrorSchema<T extends z.ZodType = typeof ApiErrorBody>(error?: T) {
  return z.object({
    data: z.null(),
    meta: ApiMeta,
    error: (error ?? ApiErrorBody) as T,
  });
}

export const ApiErrorResponse = apiErrorSchema();
export type ApiErrorResponse = z.infer<typeof ApiErrorResponse>;

export interface ApiResponse<T> {
  data: T | null;
  meta: { requestId?: string; nextCursor?: string | null; [key: string]: unknown };
  error: ApiErrorBody | null;
}

export interface PaginatedResult<T> {
  items: T[];
  nextCursor: string | null;
}

export const Health = z.object({
  status: z.literal("ok"),
  version: z.string().nullable(),
});
export type Health = z.infer<typeof Health>;

// ── Zalogowana osoba i firma (z MonoriseCore) ───────────────────────────────

/**
 * Możliwości zalogowanej osoby w FynraFinance wyliczone z migawki uprawnień Core.
 * `manageSettings` jest prawdziwe tylko przy zakresie całej firmy (ADR-0111), a `completeInvoices` przy
 * `entries.manage` w całej firmie: taka osoba uzupełnia faktury za Monorise (ADR-0127). `readLaborCosts` wymaga
 * `labor_costs.read` i `reports.read` w całej firmie (ADR-0128).
 * Własne wydatki osoba z dostępem do FynraFinance widzi zawsze, niezależnie od tych pól.
 */
export const Capabilities = z.object({
  hasProductAccess: z.boolean(),
  submitExpenses: z.boolean(),
  readExpenses: z.boolean(),
  approveExpenses: z.boolean(),
  manageEntries: z.boolean(),
  completeInvoices: z.boolean(),
  readBudgets: z.boolean(),
  manageBudgets: z.boolean(),
  readReports: z.boolean(),
  readLaborCosts: z.boolean(),
  manageSettings: z.boolean(),
});
export type Capabilities = z.infer<typeof Capabilities>;

export const Me = z.object({
  account: z.object({
    id: z.string(),
    /** `null` w trybie wsparcia: operator nie ma konta w firmie. */
    email: z.string().nullable(),
  }),
  employee: z.object({
    id: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    fullName: z.string(),
    jobTitle: z.string().nullable(),
  }),
  organization: z.object({
    id: z.string(),
    name: z.string(),
  }),
  /** Aplikacje Monorise dostępne dla zalogowanej osoby w tej firmie (ADR-0118). */
  apps: z.object({
    products: z.array(z.string()),
    portal: z.boolean(),
  }),
  /** Tryb wsparcia (ADR-0119): operator Monorise ogląda dane firmy do końca zgody Ownera. Dla osób z firmy `null`. */
  support: z.object({ expiresAt: z.iso.datetime() }).nullable(),
  capabilities: Capabilities,
});
export type Me = z.infer<typeof Me>;

export * from "./budgets.js";
export * from "./expenses.js";
export * from "./incomes.js";
export * from "./labor-costs.js";
export * from "./permissions.js";
export * from "./projects.js";
export * from "./reports.js";
export * from "./settings.js";
