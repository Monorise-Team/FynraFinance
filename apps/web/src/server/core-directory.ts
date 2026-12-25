import "server-only";
import type { Session } from "@monorise-team/auth/next";
import { paginate, type CoreClient } from "@monorise-team/sdk";
import { FYNRAFINANCE_PERMISSIONS, type Unit } from "@fynrafinance/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { createUserCoreClient, getMachineCoreClient } from "./core";

/**
 * Katalog firmy z MonoriseCore dla FynraFinance: pracownicy, członkostwa w jednostkach i jednostki Core.
 * FynraFinance nie kopiuje struktury firmy do swojej bazy (ADR-0111); dane trzymamy krótko w pamięci procesu.
 */

export const DIRECTORY_TTL_MS = 60 * 1_000;
export const DIRECTORY_MAX_ORGS = 500;
/** Limit stron po 100 rekordów (5000 pracowników i członkostw) przy jednym odświeżeniu. */
export const DIRECTORY_MAX_PAGES = 50;

export const DIRECTORY_UNAVAILABLE_MESSAGE = "Katalog firmy MonoriseCore jest chwilowo niedostępny";

export interface DirectoryPerson {
  readonly employeeId: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly fullName: string;
  readonly accountId: string | null;
  readonly status: string;
}

export interface OrganizationDirectory {
  readonly people: ReadonlyMap<string, DirectoryPerson>;
  readonly peopleByAccount: ReadonlyMap<string, DirectoryPerson>;
  /** Kierownicy (`LEADER`) każdej jednostki: identyfikatory pracowników, np. do e-maili o wydatkach do akceptacji. */
  readonly leadersByUnit: ReadonlyMap<string, readonly string[]>;
  readonly unitsByEmployee: ReadonlyMap<string, readonly string[]>;
}

interface DirectoryCacheEntry {
  readonly directory: OrganizationDirectory;
  readonly expiresAt: number;
}

interface UnitsCacheEntry {
  readonly units: readonly Unit[];
  readonly namesById: ReadonlyMap<string, string>;
  readonly expiresAt: number;
}

const processGlobal = globalThis as typeof globalThis & {
  __fynrafinanceDirectoryCache?: Map<string, DirectoryCacheEntry>;
  __fynrafinanceDirectoryInFlight?: Map<string, Promise<OrganizationDirectory>>;
  __fynrafinanceUnitsCache?: Map<string, UnitsCacheEntry>;
};
const directoryCache = (processGlobal.__fynrafinanceDirectoryCache ??= new Map());
const directoryInFlight = (processGlobal.__fynrafinanceDirectoryInFlight ??= new Map());
const unitsCache = (processGlobal.__fynrafinanceUnitsCache ??= new Map());

/** Czyści pamięć katalogu i jednostek (całą albo jednej firmy), np. w testach. */
export function invalidateDirectoryCache(organizationId?: string): void {
  if (organizationId) {
    directoryCache.delete(organizationId);
    directoryInFlight.delete(organizationId);
    unitsCache.delete(organizationId);
  } else {
    directoryCache.clear();
    directoryInFlight.clear();
    unitsCache.clear();
  }
}

async function loadDirectory(
  organizationId: string,
  core: Pick<CoreClient, "listProductDirectoryEmployees" | "listProductDirectoryUnitMembers">,
): Promise<OrganizationDirectory> {
  const people = new Map<string, DirectoryPerson>();
  const peopleByAccount = new Map<string, DirectoryPerson>();
  const units = new Map<string, string[]>();
  const leaders = new Map<string, string[]>();

  for await (const employee of paginate(core.listProductDirectoryEmployees, {
    path: { productKey: FYNRAFINANCE_PERMISSIONS.product },
    query: { organizationId, limit: 100 },
  })) {
    const person: DirectoryPerson = {
      employeeId: employee.id,
      firstName: employee.firstName,
      lastName: employee.lastName,
      fullName: `${employee.firstName} ${employee.lastName}`.trim(),
      accountId: employee.accountId,
      status: employee.status,
    };
    people.set(employee.id, person);
    if (employee.accountId) {
      peopleByAccount.set(employee.accountId.toLowerCase(), person);
    }
    if (people.size >= DIRECTORY_MAX_PAGES * 100) {
      console.warn("[fynrafinance.directory] Katalog firmy przekracza limit pracowników; lista jest niepełna");
      break;
    }
  }

  let memberships = 0;
  for await (const member of paginate(core.listProductDirectoryUnitMembers, {
    path: { productKey: FYNRAFINANCE_PERMISSIONS.product },
    query: { organizationId, limit: 100 },
  })) {
    const list = units.get(member.employeeId) ?? [];
    if (!list.includes(member.unitId)) list.push(member.unitId);
    units.set(member.employeeId, list);
    if (member.role === "LEADER") {
      const unitLeaders = leaders.get(member.unitId) ?? [];
      if (!unitLeaders.includes(member.employeeId)) unitLeaders.push(member.employeeId);
      leaders.set(member.unitId, unitLeaders);
    }
    if (++memberships >= DIRECTORY_MAX_PAGES * 100 * 4) {
      console.warn("[fynrafinance.directory] Katalog firmy przekracza limit członkostw; lista jest niepełna");
      break;
    }
  }

  return { people, peopleByAccount, unitsByEmployee: units, leadersByUnit: leaders };
}

/**
 * Katalog firmy z pamięci (60 s, jedno pobranie naraz na firmę). Błąd Core kończy się `503`
 * i nie trafia do pamięci, więc kolejne żądanie spróbuje ponownie.
 */
export async function getOrganizationDirectory(
  organizationId: string,
  options: {
    core?: Pick<CoreClient, "listProductDirectoryEmployees" | "listProductDirectoryUnitMembers">;
    now?: () => number;
  } = {},
): Promise<OrganizationDirectory> {
  const now = options.now ?? Date.now;
  const cached = directoryCache.get(organizationId);
  if (cached && cached.expiresAt > now()) {
    return cached.directory;
  }
  const pending = directoryInFlight.get(organizationId);
  if (pending) return pending;

  const promise = loadDirectory(organizationId, options.core ?? getMachineCoreClient())
    .then((directory) => {
      if (directoryCache.size >= DIRECTORY_MAX_ORGS && !directoryCache.has(organizationId)) {
        const oldest = directoryCache.keys().next().value;
        if (oldest !== undefined) directoryCache.delete(oldest);
      }
      directoryCache.set(organizationId, { directory, expiresAt: now() + DIRECTORY_TTL_MS });
      return directory;
    })
    .catch((error: unknown) => {
      if (error instanceof ApiFailure && error.status !== 503) throw error;
      console.warn(
        `[fynrafinance.directory] Nie udało się pobrać katalogu firmy (${error instanceof Error ? error.name : "błąd"})`,
      );
      throw new ApiFailure(503, "INTERNAL_ERROR", DIRECTORY_UNAVAILABLE_MESSAGE);
    })
    .finally(() => {
      directoryInFlight.delete(organizationId);
    });
  directoryInFlight.set(organizationId, promise);
  return promise;
}

/** Best-effort pobieranie katalogu firmy do wyświetlania nazw osób (zwraca `null` przy błędzie Core). */
export async function tryGetOrganizationDirectory(organizationId: string): Promise<OrganizationDirectory | null> {
  try {
    return await getOrganizationDirectory(organizationId);
  } catch {
    return null;
  }
}

/** Aktywne jednostki z katalogu produktu, bez zalogowanej osoby z firmy. */
function fetchDirectoryUnits(organizationId: string) {
  return paginate(getMachineCoreClient().listProductDirectoryUnits, {
    path: { productKey: FYNRAFINANCE_PERMISSIONS.product },
    query: { organizationId, status: "ACTIVE", limit: 100 },
  });
}

/** Aktywne jednostki firmy dla zadań w tle, np. przy fakturze za Monorise (ADR-0127). Błąd Core rzuca wyjątek. */
export async function listActiveUnits(
  organizationId: string,
): Promise<{ readonly id: string; readonly parentId: string | null }[]> {
  const units: { id: string; parentId: string | null }[] = [];
  for await (const { id, parentId } of fetchDirectoryUnits(organizationId)) units.push({ id, parentId });
  return units;
}

/** Aktywne jednostki z Core. Core API nie przyjmuje tokenu operatora (ADR-0119), więc jemu podaje je katalog produktu. */
function fetchActiveUnits(caller: Caller, session: Session) {
  if (caller.support) return fetchDirectoryUnits(caller.organizationId);
  return paginate(createUserCoreClient(session).listUnits, { query: { status: "ACTIVE", limit: 100 } });
}

/**
 * Aktywne jednostki firmy z MonoriseCore (`GET /core/v1/units`) w imieniu zalogowanej osoby;
 * wymaga sesji przeglądarki (BFF). Buforuje nazwy jednostek firmy na 60 s.
 */
export async function listCoreUnits(caller: Caller, now: () => number = Date.now): Promise<Unit[]> {
  if (!caller.session) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Lista jednostek jest dostępna tylko w sesji przeglądarki");
  }
  const units: Unit[] = [];
  try {
    for await (const unit of fetchActiveUnits(caller, caller.session)) {
      units.push({ id: unit.id, name: unit.name, type: unit.type, parentId: unit.parentId });
      if (units.length >= 5_000) break;
    }
  } catch (error) {
    if (error instanceof ApiFailure) throw error;
    console.warn(
      `[fynrafinance.directory] Nie udało się pobrać jednostek (${error instanceof Error ? error.name : "błąd"})`,
    );
    throw new ApiFailure(503, "INTERNAL_ERROR", DIRECTORY_UNAVAILABLE_MESSAGE);
  }
  units.sort((a, b) => a.name.localeCompare(b.name, "pl"));

  const namesById = new Map<string, string>();
  for (const unit of units) {
    namesById.set(unit.id, unit.name);
  }
  if (unitsCache.size >= DIRECTORY_MAX_ORGS && !unitsCache.has(caller.organizationId)) {
    const oldest = unitsCache.keys().next().value;
    if (oldest !== undefined) unitsCache.delete(oldest);
  }
  unitsCache.set(caller.organizationId, { units, namesById, expiresAt: now() + DIRECTORY_TTL_MS });

  return units;
}

/** Best-effort mapa nazw jednostek z pamięci podręcznej (albo z sesji, gdy pamięć jest pusta). */
export async function tryGetOrganizationUnitNames(
  caller: Caller,
  now: () => number = Date.now,
): Promise<ReadonlyMap<string, string>> {
  const cached = unitsCache.get(caller.organizationId);
  if (cached && cached.expiresAt > now()) {
    return cached.namesById;
  }
  if (caller.session) {
    try {
      await listCoreUnits(caller, now);
      return unitsCache.get(caller.organizationId)?.namesById ?? new Map();
    } catch {
      return cached?.namesById ?? new Map();
    }
  }
  return new Map();
}

/** Zwraca identyfikator jednostki i wszystkich jej jednostek podrzędnych na podstawie `parentId`. */
export function expandUnitSubtree(
  unitId: string,
  units: readonly { readonly id: string; readonly parentId: string | null }[],
): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const unit of units) {
    if (!unit.parentId) continue;
    const list = childrenByParent.get(unit.parentId) ?? [];
    list.push(unit.id);
    childrenByParent.set(unit.parentId, list);
  }

  const visited = new Set<string>([unitId]);
  const queue = [unitId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const childId of childrenByParent.get(current) ?? []) {
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }
  return [...visited];
}
