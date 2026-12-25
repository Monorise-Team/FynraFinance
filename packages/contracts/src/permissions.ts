import { definePermissions, type PermissionKeyOf } from "@monorise-team/permissions";

/**
 * Uprawnienia FynraFinance deklarowane w kodzie produktu (ADR-0036, ADR-0111, karta produktu FynraFinance).
 * Manifest i gotowe role są rejestrowane w MonoriseCore poleceniem `pnpm permissions:register`.
 * Zakres (`ORGANIZATION` albo jednostki Core z poddrzewem, ADR-0033) ogranicza, czyje wydatki, budżety i raporty widać.
 * `settings.manage` (ADR-0111) i `labor_costs.read` (ADR-0128) FynraFinance uznaje wyłącznie w zakresie całej firmy.
 *
 * `support: true` dostaje operator Monorise, gdy Owner zgodzi się na dostęp serwisowy (ADR-0119): tylko odczyt,
 * w zakresie całej firmy. Szkiców, plików dokumentów i eksportów operator nie widzi.
 */
export const FYNRAFINANCE_PERMISSIONS = definePermissions("fynrafinance", {
  "expenses.submit": "Dodawanie i składanie własnych wydatków",
  "expenses.read": { description: "Podgląd wydatków w dostępnych jednostkach", support: true },
  "expenses.approve": "Akceptacja i odrzucanie wydatków innych osób w dostępnych jednostkach",
  "entries.manage": "Rozliczanie wydatków, przychody i korekty w dostępnych jednostkach",
  "budgets.read": { description: "Podgląd budżetów w dostępnych jednostkach", support: true },
  "budgets.manage": "Ustawianie budżetów w dostępnych jednostkach",
  "reports.read": { description: "Raporty i przychody w dostępnych jednostkach", support: true },
  "labor_costs.read": {
    description:
      "Koszty pracy w sumach na jednostki i projekty oraz rentowność projektów; tylko w zakresie całej firmy",
    mfa: true,
  },
  "settings.manage": {
    description: "Ustawienia FynraFinance: kategorie i ustawienia firmy; tylko w zakresie całej firmy",
    mfa: true,
  },
});

export const FYNRAFINANCE_PERMISSION_MANIFEST = FYNRAFINANCE_PERMISSIONS.manifest;

export type FynrafinancePermissionKey = PermissionKeyOf<typeof FYNRAFINANCE_PERMISSIONS>;

/** Uprawnienia, które FynraFinance uznaje tylko przy zakresie całej firmy (`ORGANIZATION`). */
export const FYNRAFINANCE_ORGANIZATION_ONLY_PERMISSIONS: readonly FynrafinancePermissionKey[] = [
  FYNRAFINANCE_PERMISSIONS.keys["labor_costs.read"],
  FYNRAFINANCE_PERMISSIONS.keys["settings.manage"],
];

export interface FynrafinanceRoleTemplate {
  readonly key: `fynrafinance.${string}`;
  readonly name: string;
  readonly description: string;
  readonly permissions: readonly [FynrafinancePermissionKey, ...FynrafinancePermissionKey[]];
}

/**
 * Gotowe role (szablony) FynraFinance wysyłane do MonoriseCore zaraz po manifeście uprawnień (ADR-0033, ADR-0036).
 */
export const FYNRAFINANCE_ROLE_TEMPLATES = [
  {
    key: "fynrafinance.employee",
    name: "Pracownik",
    description: "Dodaje własne wydatki z dokumentami i śledzi ich akceptację",
    permissions: [FYNRAFINANCE_PERMISSIONS.keys["expenses.submit"]],
  },
  {
    key: "fynrafinance.manager",
    name: "Kierownik",
    description: "Akceptuje wydatki, przegląda budżety i raporty w swoich jednostkach",
    permissions: [
      FYNRAFINANCE_PERMISSIONS.keys["expenses.submit"],
      FYNRAFINANCE_PERMISSIONS.keys["expenses.read"],
      FYNRAFINANCE_PERMISSIONS.keys["expenses.approve"],
      FYNRAFINANCE_PERMISSIONS.keys["budgets.read"],
      FYNRAFINANCE_PERMISSIONS.keys["reports.read"],
    ],
  },
  {
    key: "fynrafinance.accountant",
    name: "Księgowość",
    description:
      "Rozlicza wydatki, prowadzi przychody, budżety i raporty; ustawienia i koszty pracy tylko przy przypisaniu w zakresie całej firmy",
    permissions: [
      FYNRAFINANCE_PERMISSIONS.keys["expenses.submit"],
      FYNRAFINANCE_PERMISSIONS.keys["expenses.read"],
      FYNRAFINANCE_PERMISSIONS.keys["expenses.approve"],
      FYNRAFINANCE_PERMISSIONS.keys["entries.manage"],
      FYNRAFINANCE_PERMISSIONS.keys["budgets.read"],
      FYNRAFINANCE_PERMISSIONS.keys["budgets.manage"],
      FYNRAFINANCE_PERMISSIONS.keys["reports.read"],
      FYNRAFINANCE_PERMISSIONS.keys["labor_costs.read"],
      FYNRAFINANCE_PERMISSIONS.keys["settings.manage"],
    ],
  },
] as const satisfies readonly FynrafinanceRoleTemplate[];
