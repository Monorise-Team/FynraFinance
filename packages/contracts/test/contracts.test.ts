import { permissionKeySchema, permissionManifestSchema } from "@monorise-team/permissions";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ApiErrorResponse,
  apiListSuccessSchema,
  apiSuccessSchema,
  CreateExpenseInput,
  ERROR_CODES,
  Expense,
  Health,
  KsefNumber,
  FYNRAFINANCE_ORGANIZATION_ONLY_PERMISSIONS,
  FYNRAFINANCE_PERMISSION_MANIFEST,
  FYNRAFINANCE_PERMISSIONS,
  FYNRAFINANCE_ROLE_TEMPLATES,
  Me,
  RejectExpenseInput,
  SetExchangeRateInput,
  SUPPORTED_CURRENCIES,
  VAT_RATES,
} from "../src/index.js";

/** Minimalny schemat żądania `PUT /core/v1/products/{productKey}/role-templates` zgodny z MonoriseCore. */
const CoreRoleTemplateKey = z.string().regex(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)+$/);
const CoreRoleTemplateEntry = z.object({
  key: CoreRoleTemplateKey,
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(500).nullable().optional(),
  permissions: z
    .array(permissionKeySchema)
    .min(1)
    .max(200)
    .refine((keys) => new Set(keys).size === keys.length, "Zduplikowane klucze uprawnień w roli"),
});
const CoreRegisterRoleTemplatesRequest = z
  .array(CoreRoleTemplateEntry)
  .max(100)
  .refine((entries) => new Set(entries.map((entry) => entry.key)).size === entries.length, "Zduplikowane klucze ról");

describe("manifest uprawnień FynraFinance", () => {
  it("spełnia schemat manifestu z @monorise-team/permissions", () => {
    const parsed = permissionManifestSchema.parse(FYNRAFINANCE_PERMISSION_MANIFEST);
    expect(parsed).toHaveLength(9);
    expect(FYNRAFINANCE_PERMISSIONS.product).toBe("fynrafinance");
  });

  it("zawiera wszystkie uprawnienia FynraFinance i opisy po polsku", () => {
    expect(Object.values(FYNRAFINANCE_PERMISSIONS.keys)).toEqual([
      "fynrafinance.expenses.submit",
      "fynrafinance.expenses.read",
      "fynrafinance.expenses.approve",
      "fynrafinance.entries.manage",
      "fynrafinance.budgets.read",
      "fynrafinance.budgets.manage",
      "fynrafinance.reports.read",
      "fynrafinance.labor_costs.read",
      "fynrafinance.settings.manage",
    ]);
    expect(FYNRAFINANCE_ORGANIZATION_ONLY_PERMISSIONS).toEqual([
      "fynrafinance.labor_costs.read",
      "fynrafinance.settings.manage",
    ]);
    for (const entry of FYNRAFINANCE_PERMISSION_MANIFEST) {
      expect(entry.key.startsWith("fynrafinance.")).toBe(true);
      expect(entry.description.length).toBeGreaterThan(10);
    }
  });

  it("oznacza uprawnienia, które wymagają drugiego składnika logowania (ADR-0117)", () => {
    const mfa = FYNRAFINANCE_PERMISSION_MANIFEST.filter((entry) => entry.mfa === true).map((entry) => entry.key);
    expect(mfa).toEqual(["fynrafinance.labor_costs.read", "fynrafinance.settings.manage"]);
    for (const entry of FYNRAFINANCE_PERMISSION_MANIFEST) {
      if (!mfa.includes(entry.key)) expect(entry).not.toHaveProperty("mfa");
    }
  });

  it("operatorowi w trybie wsparcia (ADR-0119) daje tylko podgląd wydatków, budżetów i raportów", () => {
    const support = FYNRAFINANCE_PERMISSION_MANIFEST.filter((entry) => entry.support === true).map(
      (entry) => entry.key,
    );
    expect(support).toEqual(["fynrafinance.expenses.read", "fynrafinance.budgets.read", "fynrafinance.reports.read"]);
  });
});

describe("gotowe role (szablony) FynraFinance", () => {
  it("spełniają schemat żądania MonoriseCore i mają prefiks fynrafinance.", () => {
    const parsed = CoreRegisterRoleTemplatesRequest.parse(FYNRAFINANCE_ROLE_TEMPLATES);
    expect(parsed).toHaveLength(3);
    for (const template of parsed) {
      expect(template.key.startsWith("fynrafinance.")).toBe(true);
    }
  });

  it("odwołują się wyłącznie do uprawnień z manifestu FynraFinance", () => {
    const manifestKeys = new Set<string>(FYNRAFINANCE_PERMISSION_MANIFEST.map((entry) => entry.key));
    for (const template of FYNRAFINANCE_ROLE_TEMPLATES) {
      for (const permission of template.permissions) {
        expect(manifestKeys.has(permission)).toBe(true);
      }
    }
  });

  it("definiują role Pracownik, Kierownik i Księgowość z oczekiwanymi uprawnieniami", () => {
    const byKey = new Map<string, (typeof FYNRAFINANCE_ROLE_TEMPLATES)[number]>(
      FYNRAFINANCE_ROLE_TEMPLATES.map((template) => [template.key, template]),
    );

    expect(byKey.get("fynrafinance.employee")?.name).toBe("Pracownik");
    expect(byKey.get("fynrafinance.employee")?.permissions).toEqual(["fynrafinance.expenses.submit"]);

    expect(byKey.get("fynrafinance.manager")?.name).toBe("Kierownik");
    expect(byKey.get("fynrafinance.manager")?.permissions).toEqual([
      "fynrafinance.expenses.submit",
      "fynrafinance.expenses.read",
      "fynrafinance.expenses.approve",
      "fynrafinance.budgets.read",
      "fynrafinance.reports.read",
    ]);

    // Księgowość ma wszystkie uprawnienia; ustawienia działają tylko w zakresie całej firmy (ADR-0111)
    expect(byKey.get("fynrafinance.accountant")?.name).toBe("Księgowość");
    expect([...(byKey.get("fynrafinance.accountant")?.permissions ?? [])].sort()).toEqual(
      FYNRAFINANCE_PERMISSION_MANIFEST.map((entry) => entry.key).sort(),
    );

    // Pracownik i Kierownik nie rozliczają, nie ustawiają budżetów, nie widzą kosztów pracy i nie zmieniają ustawień
    for (const key of ["fynrafinance.employee", "fynrafinance.manager"]) {
      const permissions: readonly string[] = byKey.get(key)?.permissions ?? [];
      for (const forbidden of [
        "fynrafinance.entries.manage",
        "fynrafinance.budgets.manage",
        "fynrafinance.labor_costs.read",
        "fynrafinance.settings.manage",
      ]) {
        expect(permissions).not.toContain(forbidden);
      }
    }
  });
});

describe("schematy kopert API i profilu Me", () => {
  it("waliduje capabilities w Me", () => {
    const meParsed = Me.parse({
      account: { id: "acc-1", email: "anna@acme.test" },
      employee: { id: "emp-1", firstName: "Anna", lastName: "Nowak", fullName: "Anna Nowak", jobTitle: null },
      organization: { id: "org-1", name: "Acme" },
      apps: { products: ["fynrafinance"], portal: false },
      support: null,
      capabilities: {
        hasProductAccess: true,
        submitExpenses: true,
        readExpenses: true,
        approveExpenses: false,
        manageEntries: false,
        completeInvoices: false,
        readBudgets: false,
        manageBudgets: false,
        readReports: false,
        readLaborCosts: false,
        manageSettings: false,
      },
    });
    expect(meParsed.apps).toEqual({ products: ["fynrafinance"], portal: false });
    expect(meParsed.capabilities).toEqual({
      hasProductAccess: true,
      submitExpenses: true,
      readExpenses: true,
      approveExpenses: false,
      manageEntries: false,
      completeInvoices: false,
      readBudgets: false,
      manageBudgets: false,
      readReports: false,
      readLaborCosts: false,
      manageSettings: false,
    });
  });

  it("zawiera PRODUCT_ACCESS_REQUIRED oraz waliduje koperty sukcesu i błędu", () => {
    expect(ERROR_CODES).toContain("PRODUCT_ACCESS_REQUIRED");
    expect(
      ApiErrorResponse.parse({
        data: null,
        meta: { requestId: "req_123" },
        error: { code: "PRODUCT_ACCESS_REQUIRED", message: "Brak dostępu", details: [] },
      }).error.code,
    ).toBe("PRODUCT_ACCESS_REQUIRED");

    const healthEnvelope = apiSuccessSchema(Health).parse({
      data: { status: "ok", version: "0.0.0" },
      meta: { requestId: "req_123" },
      error: null,
    });
    expect(healthEnvelope.data.status).toBe("ok");
  });

  it("waliduje schematy wydatków, walut, stawek VAT i błędów domenowych", () => {
    for (const code of ["SELF_APPROVAL_FORBIDDEN", "CATEGORY_IN_USE", "EXCHANGE_RATE_REQUIRED", "PAYLOAD_TOO_LARGE"]) {
      expect(ERROR_CODES).toContain(code);
    }
    expect(SUPPORTED_CURRENCIES).toEqual(["PLN", "EUR", "USD", "GBP", "CHF", "CZK", "SEK", "NOK", "DKK"]);
    expect(VAT_RATES).toEqual(["23", "8", "5", "0", "zw", "np", "oo"]);

    const draft = CreateExpenseInput.parse({
      merchantName: "Hurtownia Folia",
      documentDate: "2026-12-07",
      lines: [{ netAmount: 50000, vatRate: "23" }],
    });
    expect(draft.currency).toBe("PLN");

    expect(() => RejectExpenseInput.parse({ reason: "   " })).toThrow();
    expect(SetExchangeRateInput.parse({ rate: "4.2954", date: "2026-12-04" }).rate).toBe("4.2954");
    expect(() => SetExchangeRateInput.parse({ rate: "0", date: "2026-12-04" })).toThrow();

    const listEnvelope = apiListSuccessSchema(Expense.array()).parse({
      data: [],
      meta: { requestId: "req_list", nextCursor: null },
      error: null,
    });
    expect(listEnvelope.meta.nextCursor).toBeNull();
  });

  it("sprowadza numer KSeF do jednego zapisu", () => {
    const number = "1234563218-20261225-0A1B2C3D4E5F-7A";
    for (const written of [number, " 1234563218-20261225-0a1b2c3d4e5f-7a ", "1234563218-20261225-0A1B2C-3D4E5F-7A"]) {
      expect(KsefNumber.parse(written)).toBe(number);
    }
    for (const wrong of ["", "FV/12/2026/001", "1234563218-20261225-0A1B2C3D4E5F"]) {
      expect(KsefNumber.safeParse(wrong).success).toBe(false);
    }
  });
});
