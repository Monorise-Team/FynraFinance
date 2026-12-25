import "server-only";
import { FYNRAFINANCE_PERMISSIONS } from "@fynrafinance/contracts";
import type { PrismaClient } from "@fynrafinance/db";
import { CoreApiError, paginate, type CoreClient } from "@monorise-team/sdk";
import { createDataExports, type DataExportJob, type DataExports, type ExportWriter } from "@monorise-team/sdk/exports";
import { config } from "./config";
import { getDataRequestsCoreClient, getMachineCoreClient } from "./core";
import { CoreMachineTokenError } from "./core-machine";
import { writeCompanyTables, type ExportPeople } from "./data-export-tables";
import { getDb } from "./db";
import { getObject, type FileStorage } from "./file-storage";

/**
 * Część FynraFinance w eksporcie danych firmy (K-26, ADR-0120): kategorie, wydatki, przychody, budżety,
 * ostrzeżenia budżetów, sumy kosztów pracy i dokumenty wszystkich osób. Nową tabelę w bazie dopisz tutaj albo do
 * `NOT_EXPORTED_MODELS`; pilnuje tego test.
 */

export const EXPORTED_MODELS = [
  "ExpenseCategory",
  "Expense",
  "ExpenseLine",
  "ExpenseEvent",
  "ExpenseDocument",
  "IncomeCategory",
  "Income",
  "IncomeLine",
  "IncomeDocument",
  "Budget",
  "BudgetAlert",
  "KivotasksProject",
  "LaborCostMonth",
  "OrganizationSettings",
] as const;

/** Tabele, których celowo nie ma w eksporcie, z powodem. */
export const NOT_EXPORTED_MODELS: Readonly<Record<string, string>> = {
  Session: "sesje i zaszyfrowane tokeny",
  EventFeedCursor: "stan techniczny odbioru zdarzeń",
  ProcessedEvent: "stan techniczny odbioru zdarzeń",
  ExchangeRate: "publiczne kursy NBP, wspólne dla wszystkich firm",
  InboxItem: "osobista skrzynka powiadomień, przekroczenia budżetów są w ostrzeżeniach budżetów",
  DocumentOrganization: "lista techniczna firm do przeliczania zużycia miejsca na pliki",
  PersonRemoval: "stan zleceń, które eksportuje Core",
  PersonRemovalFile: "kolejka techniczna usuwania plików po usunięciu danych osoby",
  CompanyRemoval: "znacznik firmy, której dane już usunięto",
  MonoriseInvoiceImport: "kolejka techniczna; same faktury eksportuje Core",
  LaborCostPart: "części miesiąca kosztów pracy, które czekają na komplet; pełne miesiące są w eksporcie",
};

export interface CollectOptions {
  readonly db: PrismaClient;
  readonly core: Pick<CoreClient, "listProductDirectoryEmployees">;
  readonly storage?: Pick<FileStorage, "getObject">;
  readonly pageSize?: number;
}

const DEFAULT_PAGE_SIZE = 500;

function describeExportError(error: unknown): string {
  if (error instanceof CoreApiError) {
    return `CoreApiError (HTTP ${error.status}, ${error.code})`;
  }
  if (error instanceof CoreMachineTokenError) {
    const parts = [error.status !== undefined ? `HTTP ${error.status}` : null, error.code ?? null].filter(Boolean);
    return parts.length > 0 ? `CoreMachineTokenError (${parts.join(", ")})` : "CoreMachineTokenError";
  }
  return error instanceof Error ? error.name : "UnknownError";
}

/**
 * Imiona i nazwiska z Core (dla usuniętych osób Core oddaje już zamaskowany opis typu „Usunięta osoba #1”).
 * Gdy dostęp firmy do FynraFinance już się skończył, Core ich nie poda, więc zostają same identyfikatory.
 */
async function loadPeople(
  core: CollectOptions["core"],
  organizationId: string,
  signal: AbortSignal,
): Promise<ExportPeople> {
  const byEmployee = new Map<string, string>();
  const byAccount = new Map<string, string>();
  const employeeIdByAccount = new Map<string, string>();
  try {
    for await (const person of paginate(core.listProductDirectoryEmployees, {
      path: { productKey: FYNRAFINANCE_PERMISSIONS.product },
      query: { organizationId, limit: 100 },
      signal,
    })) {
      const name = `${person.firstName} ${person.lastName}`.trim();
      byEmployee.set(person.id, name);
      if (person.accountId) {
        const accountKey = person.accountId.toLowerCase();
        byAccount.set(accountKey, name);
        employeeIdByAccount.set(accountKey, person.id);
      }
    }
  } catch (error) {
    if (!(error instanceof CoreApiError) || (error.status !== 403 && error.status !== 404)) throw error;
  }
  return { byEmployee, byAccount, employeeIdByAccount };
}

/** Zapisuje wszystkie dane i pliki dokumentów jednej firmy do archiwum eksportu. */
export async function collectCompanyData(
  writer: ExportWriter,
  job: DataExportJob,
  signal: AbortSignal,
  { db, core, storage = { getObject }, pageSize = DEFAULT_PAGE_SIZE }: CollectOptions,
): Promise<void> {
  const people = await loadPeople(core, job.organizationId, signal);
  await writeCompanyTables(writer, {
    db,
    organizationId: job.organizationId,
    pageSize,
    signal,
    people,
    storage,
  });
}

export function createFynraFinanceDataExports(): DataExports {
  return createDataExports({
    core: getDataRequestsCoreClient(),
    productKey: FYNRAFINANCE_PERMISSIONS.product,
    title: "FynraFinance",
    collect: (writer, job, signal) =>
      collectCompanyData(writer, job, signal, { db: getDb(), core: getMachineCoreClient() }),
    intervalMs: config.dataExportsIntervalMs,
    onError: (error, job) => {
      console.warn(
        `[fynrafinance.data-exports] Eksport ${job?.exportId ?? "(odbiór z Core)"} wróci później (${describeExportError(error)}).`,
      );
    },
  });
}

// Jedna pętla na proces, także przy osobnych kopiach modułów w Next.js i przeładowaniu w development.
const processGlobal = globalThis as typeof globalThis & { __fynrafinanceDataExports?: DataExports };

/** Przygotowuje części eksportu zlecone przez Core, gdy `config.dataExportsIntervalMs > 0`. */
export function startDataExports(): void {
  if (processGlobal.__fynrafinanceDataExports || config.dataExportsIntervalMs <= 0) return;
  processGlobal.__fynrafinanceDataExports = createFynraFinanceDataExports();
  processGlobal.__fynrafinanceDataExports.start();
}

/** Sprawdza zlecenia od razu, po zdarzeniu `organization.data_export.requested`. */
export function wakeDataExports(): void {
  processGlobal.__fynrafinanceDataExports?.wake();
}
