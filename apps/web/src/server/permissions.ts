import "server-only";
import {
  can,
  createPermissionCache,
  scopeOf,
  type AccessScope,
  type PermissionCacheFilter,
  type PermissionSnapshot,
} from "@monorise-team/permissions";
import { FYNRAFINANCE_PERMISSIONS, type Capabilities, type FynrafinancePermissionKey } from "@fynrafinance/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { getMachineCoreClient } from "./core";

/**
 * Komunikat zwracany, gdy produkt `fynrafinance` nie znajduje się w `snapshot.products` (brak dostępu firmy
 * albo brak włączonego FynraFinance na koncie; z samej migawki nie da się tych sytuacji rozróżnić).
 */
export const PRODUCT_ACCESS_REQUIRED_MESSAGE =
  "FynraFinance nie jest włączony dla Twojego konta. Poproś Ownera firmy o dostęp.";

type PermissionCache = ReturnType<typeof createPermissionCache>;

/**
 * Jedna pamięć na proces. Next.js wczytuje `instrumentation.ts` (pobieranie zdarzeń z Core) i trasy API
 * jako osobne kopie modułów, więc zwykła zmienna modułu dałaby dwie różne pamięci: zdarzenie czyściłoby
 * nie tę, z której korzystają trasy.
 */
const processGlobal = globalThis as typeof globalThis & { __fynrafinancePermissionCache?: PermissionCache };
const permissionCache = (processGlobal.__fynrafinancePermissionCache ??= createPermissionCache({
  load: ({ organizationId, accountId }) =>
    getMachineCoreClient().getProductPermissionSnapshot({
      path: { productKey: FYNRAFINANCE_PERMISSIONS.product },
      query: { organizationId, accountId },
    }),
}));

/**
 * Pobiera migawkę uprawnień z pamięci podręcznej (5 min, odświeżana od razu przy wyższym `authz_rev`).
 * `organizationId`, `accountId` i `authzRevision` pochodzą wyłącznie ze zweryfikowanego tokenu/sesji.
 */
export function getPermissionSnapshot(caller: Caller): Promise<PermissionSnapshot> {
  return permissionCache.get({
    organizationId: caller.organizationId,
    accountId: caller.accountId,
    authzRevision: caller.context.authzRevision,
  });
}

/**
 * Pobiera migawkę uprawnień wskazanego konta z tej samej pamięci podręcznej (bez `authz_rev` z tokenu),
 * np. przy ustalaniu adresatów e-maili o wydatkach do akceptacji.
 */
export function getPermissionSnapshotForAccount(target: {
  organizationId: string;
  accountId: string;
}): Promise<PermissionSnapshot> {
  return permissionCache.get({
    organizationId: target.organizationId,
    accountId: target.accountId,
    authzRevision: 0,
  });
}

/** Czyści pamięć podręczną migawek uprawnień (np. w testach lub po zdarzeniu zmiany uprawnień). */
export function invalidatePermissionCache(filter?: PermissionCacheFilter): void {
  permissionCache.invalidate(filter);
}

export function assertProductAccess(snapshot: PermissionSnapshot): void {
  if (!snapshot.products.includes(FYNRAFINANCE_PERMISSIONS.product)) {
    throw new ApiFailure(403, "PRODUCT_ACCESS_REQUIRED", PRODUCT_ACCESS_REQUIRED_MESSAGE);
  }
}

/**
 * Wylicza możliwości widoczne w interfejsie FynraFinance na podstawie migawki uprawnień z Core.
 */
export function capabilitiesFromSnapshot(snapshot: PermissionSnapshot): Capabilities {
  const keys = FYNRAFINANCE_PERMISSIONS.keys;
  return {
    hasProductAccess: snapshot.products.includes(FYNRAFINANCE_PERMISSIONS.product),
    submitExpenses: can(snapshot, keys["expenses.submit"]),
    readExpenses: can(snapshot, keys["expenses.read"]),
    approveExpenses: can(snapshot, keys["expenses.approve"]),
    manageEntries: can(snapshot, keys["entries.manage"]),
    completeInvoices: canOrganizationWide(snapshot, keys["entries.manage"]),
    readBudgets: can(snapshot, keys["budgets.read"]),
    manageBudgets: can(snapshot, keys["budgets.manage"]),
    readReports: can(snapshot, keys["reports.read"]),
    readLaborCosts: canReadLaborCosts(snapshot),
    manageSettings: canOrganizationWide(snapshot, keys["settings.manage"]),
  };
}

/**
 * Czy uprawnienie obowiązuje w zakresie całej firmy (`ORGANIZATION`). Ustawienia firmy (`settings.manage`)
 * FynraFinance uznaje tylko w takim zakresie: przypisanie ograniczone do jednostek nie daje dostępu (ADR-0111).
 * Tak samo uzupełnianie faktur za Monorise (`entries.manage`), bo te nie mają jeszcze jednostki (ADR-0127).
 */
export function canOrganizationWide(snapshot: PermissionSnapshot, permission: FynrafinancePermissionKey): boolean {
  return (
    snapshot.products.includes(FYNRAFINANCE_PERMISSIONS.product) &&
    scopeOf(snapshot, permission).type === "ORGANIZATION"
  );
}

/**
 * Koszty pracy i rentowność projektów (ADR-0128). HiraHR podaje sumy dla całej firmy, a raport zestawia je
 * z przychodami i wydatkami, więc potrzebne są oba uprawnienia, każde w zakresie całej firmy.
 */
export function canReadLaborCosts(snapshot: PermissionSnapshot): boolean {
  const keys = FYNRAFINANCE_PERMISSIONS.keys;
  return canOrganizationWide(snapshot, keys["labor_costs.read"]) && canOrganizationWide(snapshot, keys["reports.read"]);
}

/**
 * Wymaga uprawnienia w zakresie całej firmy (`403 PERMISSION_DENIED` przy zakresie ograniczonym albo braku).
 * Używane dla ustawień firmy (`fynrafinance.settings.manage`).
 */
export async function assertOrganizationWidePermission(
  caller: Caller,
  permission: FynrafinancePermissionKey,
): Promise<PermissionSnapshot> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  if (!canOrganizationWide(snapshot, permission)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do tej operacji");
  }
  return snapshot;
}

/** Zwraca możliwości zalogowanej osoby dla trasy `GET /api/v1/me`. */
export async function getUserCapabilities(caller: Caller): Promise<Capabilities> {
  const snapshot = await getPermissionSnapshot(caller);
  return capabilitiesFromSnapshot(snapshot);
}

/**
 * Jedyny punkt sprawdzania uprawnień po stronie serwera FynraFinance (ADR-0036).
 * Sprawdza obecność produktu `fynrafinance` w migawce (`403 PRODUCT_ACCESS_REQUIRED`)
 * oraz wskazane uprawnienie (`403 PERMISSION_DENIED`).
 */
export async function assertPermission(
  caller: Caller,
  permission: FynrafinancePermissionKey,
): Promise<PermissionSnapshot> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  if (!can(snapshot, permission)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do tej operacji");
  }
  return snapshot;
}

/**
 * Zwraca efektywny zakres uprawnienia (`ORGANIZATION` albo `LIMITED`: `unitIds` / `resourceIds`).
 * Brak produktu daje `403 PRODUCT_ACCESS_REQUIRED`, a zakres `NONE` daje `403 PERMISSION_DENIED`.
 */
export async function assertPermissionScope(
  caller: Caller,
  permission: FynrafinancePermissionKey,
): Promise<Exclude<AccessScope, { type: "NONE" }>> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  const scope = scopeOf(snapshot, permission);
  if (scope.type === "NONE") {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do tej operacji");
  }
  return scope;
}
