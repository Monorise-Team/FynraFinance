import "server-only";
import { FYNRAFINANCE_PERMISSIONS, ReportSummaryQuery, type BudgetPeriod } from "@fynrafinance/contracts";
import { scopeOf, type PermissionSnapshot } from "@monorise-team/permissions";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { periodEndExclusive, periodLastDay, periodStartError } from "./budget-periods";
import { expandUnitSubtree } from "./core-directory";
import { scopeCoversUnit } from "./expenses-access";
import { assertProductAccess, getPermissionSnapshot } from "./permissions";

const REPORTS_READ = FYNRAFINANCE_PERMISSIONS.keys["reports.read"];

interface UnitFilter {
  /** `null`: bez ograniczenia jednostek (cała firma). */
  readonly unitIds: readonly string[] | null;
  /** Jednostki pokazane w raporcie (zakres osoby, zawężony do poddrzewa wybranej jednostki). */
  readonly visibleUnitIds: readonly string[];
}

/** Sprawdzone zapytanie o raport: okres i jednostki, które osoba może zobaczyć. */
export interface ReportRequest {
  readonly snapshot: PermissionSnapshot;
  readonly period: BudgetPeriod;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly endExclusive: string;
  /** Miesiące okresu `RRRR-MM`. */
  readonly months: readonly string[];
  readonly unitId: string | null;
  readonly filter: UnitFilter;
}

function monthsBetween(periodStart: string, endExclusive: string): string[] {
  const months: string[] = [];
  let year = Number(periodStart.slice(0, 4));
  let month = Number(periodStart.slice(5, 7));
  for (;;) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    if (`${key}-01` >= endExclusive) break;
    months.push(key);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
}

/** Zakres raportów osoby (`reports.read`); `403`, gdy nie obejmuje wybranej jednostki. */
function resolveUnitFilter(snapshot: PermissionSnapshot, unitId: string | null): UnitFilter {
  const scope = scopeOf(snapshot, REPORTS_READ);
  if (scope.type === "NONE") {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do raportów");
  }
  const scopeUnits = scope.type === "ORGANIZATION" ? snapshot.units.map((unit) => unit.id) : [...scope.unitIds];
  if (!unitId) {
    return { unitIds: scope.type === "ORGANIZATION" ? null : scopeUnits, visibleUnitIds: scopeUnits };
  }
  if (!scopeCoversUnit(scope, unitId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do raportów tej jednostki");
  }
  const allowed = new Set(scopeUnits);
  const subtree = expandUnitSubtree(unitId, snapshot.units).filter(
    (id) => scope.type === "ORGANIZATION" || allowed.has(id),
  );
  return { unitIds: subtree, visibleUnitIds: subtree };
}

/**
 * Sprawdza uprawnienia, a potem okres i jednostkę z adresu. Odmowa jest przed walidacją zapytania i przed bazą
 * (kontrakt produktu); `assertAllowed` dokłada wymagania pojedynczego raportu.
 */
export async function openReport(
  caller: Caller,
  searchParams: URLSearchParams,
  assertAllowed?: (snapshot: PermissionSnapshot) => void,
): Promise<ReportRequest> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  if (scopeOf(snapshot, REPORTS_READ).type === "NONE") {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do raportów");
  }
  assertAllowed?.(snapshot);
  const query = ReportSummaryQuery.parse(Object.fromEntries(searchParams.entries()));
  const startError = periodStartError(query.period, query.periodStart);
  if (startError) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [{ field: "periodStart", message: startError }]);
  }
  const unitId = query.unitId ?? null;
  const endExclusive = periodEndExclusive(query.period, query.periodStart);
  return {
    snapshot,
    period: query.period,
    periodStart: query.periodStart,
    periodEnd: periodLastDay(query.period, query.periodStart),
    endExclusive,
    months: monthsBetween(query.periodStart, endExclusive),
    unitId,
    filter: resolveUnitFilter(snapshot, unitId),
  };
}
