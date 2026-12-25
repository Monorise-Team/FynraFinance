import "server-only";
import { FYNRAFINANCE_PERMISSIONS } from "@fynrafinance/contracts";
import { isCompanyRemoved, markCompanyRemoved, withCompanyRemoval, type PrismaClient, type Tx } from "@fynrafinance/db";
import { CoreApiError, createDataDeletions, type DataDeletionJob, type DataDeletions } from "@monorise-team/sdk";
import { config } from "./config";
import { getDataRequestsCoreClient } from "./core";
import { CoreMachineTokenError } from "./core-machine";
import { getDb } from "./db";
import { companyDocumentStoragePrefixes } from "./document-helpers";
import { deleteObjectsByPrefix } from "./file-storage";

/**
 * Usunięcie danych firmy po końcu umowy (K-26, ADR-0120). Core zleca je 30 dni po zakończeniu umowy, a bez
 * potwierdzenia FynraFinance nie usunie firmy u siebie. Usuwa też dokumenty księgowe zatrzymane po usunięciu danych
 * osoby, bo obowiązek przechowywania ma firma, a dostała je w eksporcie. Nową tabelę dopisz tutaj albo do
 * `KEPT_MODELS`; pilnuje tego test.
 */

const MAX_DELETE_PASSES = 5;

/** Tabele z danymi firmy w kolejności usuwania (najpierw wiersze zależne). */
const DELETE_BY_MODEL = {
  Session: (tx, where) => tx.session.deleteMany({ where }),
  InboxItem: (tx, where) => tx.inboxItem.deleteMany({ where }),
  BudgetAlert: (tx, where) => tx.budgetAlert.deleteMany({ where }),
  Budget: (tx, where) => tx.budget.deleteMany({ where }),
  ExpenseDocument: (tx, where) => tx.expenseDocument.deleteMany({ where }),
  ExpenseEvent: (tx, where) => tx.expenseEvent.deleteMany({ where }),
  ExpenseLine: (tx, where) => tx.expenseLine.deleteMany({ where }),
  Expense: (tx, where) => tx.expense.deleteMany({ where }),
  ExpenseCategory: (tx, where) => tx.expenseCategory.deleteMany({ where }),
  IncomeDocument: (tx, where) => tx.incomeDocument.deleteMany({ where }),
  IncomeLine: (tx, where) => tx.incomeLine.deleteMany({ where }),
  Income: (tx, where) => tx.income.deleteMany({ where }),
  IncomeCategory: (tx, where) => tx.incomeCategory.deleteMany({ where }),
  KivotasksProject: (tx, where) => tx.kivotasksProject.deleteMany({ where }),
  LaborCostPart: (tx, where) => tx.laborCostPart.deleteMany({ where }),
  LaborCostMonth: (tx, where) => tx.laborCostMonth.deleteMany({ where }),
  OrganizationSettings: (tx, where) => tx.organizationSettings.deleteMany({ where }),
  MonoriseInvoiceImport: (tx, where) => tx.monoriseInvoiceImport.deleteMany({ where }),
  DocumentOrganization: (tx, where) => tx.documentOrganization.deleteMany({ where }),
  PersonRemovalFile: (tx, where) => tx.personRemovalFile.deleteMany({ where }),
  PersonRemoval: (tx, where) => tx.personRemoval.deleteMany({ where }),
} satisfies Record<string, (tx: Tx, where: { organizationId: string }) => Promise<{ count: number }>>;

export const DELETED_MODELS = Object.keys(DELETE_BY_MODEL);

/** Tabele, które zostają, z powodem. */
export const KEPT_MODELS: Readonly<Record<string, string>> = {
  CompanyRemoval: "znacznik usuniętej firmy, który zatrzymuje spóźnione zdarzenia",
  EventFeedCursor: "miejsce w kanale zdarzeń wspólne dla wszystkich firm",
  ProcessedEvent: "losowe identyfikatory zdarzeń bez firmy i osoby",
  ExchangeRate: "publiczne kursy NBP wspólne dla wszystkich firm",
};

function describeDeletionError(error: unknown): string {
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
 * Usuwa wszystkie pliki i wiersze jednej firmy. Najpierw wpisuje znacznik (odbiorca zdarzeń nic już nie zapisze),
 * potem czyści oba prefiksy plików w magazynie, a na końcu usuwa wiersze tabela po tabeli, każdą w osobnej transakcji.
 * Zadania w tle mogą jeszcze coś dopisać w trakcie usuwania, więc przebieg powtarzamy do pustego przebiegu (maks. 5).
 * Brak danych to sukces.
 */
export async function deleteCompanyData(
  db: PrismaClient,
  { organizationId, requestId }: Pick<DataDeletionJob, "organizationId" | "requestId">,
  signal?: AbortSignal,
): Promise<void> {
  // Od tej chwili odbiorca zdarzeń nic już nie zapisze dla tej firmy
  await markCompanyRemoved(db, { organizationId, requestId });
  for (const prefix of companyDocumentStoragePrefixes(organizationId)) {
    signal?.throwIfAborted();
    await deleteObjectsByPrefix(prefix, signal);
  }
  const deletors = Object.values(DELETE_BY_MODEL);
  for (let pass = 0; pass < MAX_DELETE_PASSES; pass += 1) {
    let deletedInPass = 0;
    for (const deleteRows of deletors) {
      signal?.throwIfAborted();
      const result = await withCompanyRemoval(db, organizationId, (tx) => deleteRows(tx, { organizationId }));
      deletedInPass += result.count;
    }
    if (deletedInPass === 0) return;
  }
  throw new Error("Nie udało się usunąć wszystkich wierszy firmy w pięciu przebiegach");
}

/**
 * Pomija zdarzenia firm, których dane usunięto. Blokada w `isCompanyRemoved` sprawia, że zdarzenie zapisuje się
 * w całości przed usunięciem albo wcale.
 */
export async function shouldSkipCompany(
  tx: { readonly $executeRaw?: Tx["$executeRaw"] | undefined; readonly $queryRaw?: Tx["$queryRaw"] | undefined },
  organizationId: string | null,
): Promise<boolean> {
  if (organizationId === null || !tx.$executeRaw || !tx.$queryRaw) return false; // bez firmy albo atrapa bazy w testach
  return isCompanyRemoved({ $executeRaw: tx.$executeRaw.bind(tx), $queryRaw: tx.$queryRaw.bind(tx) }, organizationId);
}

export function createFynraFinanceDataDeletions(): DataDeletions {
  return createDataDeletions({
    core: getDataRequestsCoreClient(),
    productKey: FYNRAFINANCE_PERMISSIONS.product,
    deleteCompany: (job, signal) => deleteCompanyData(getDb(), job, signal),
    intervalMs: config.dataDeletionsIntervalMs,
    onError: (error, job) => {
      console.warn(
        `[fynrafinance.data-deletions] Zlecenie ${job?.requestId ?? "(odbiór z Core)"} wróci później (${describeDeletionError(error)}).`,
      );
    },
  });
}

// Jedna pętla na proces, także przy osobnych kopiach modułów w Next.js i przeładowaniu w development.
const processGlobal = globalThis as typeof globalThis & { __fynrafinanceDataDeletions?: DataDeletions };

/** Usuwa dane firm na zlecenie Core, gdy `config.dataDeletionsIntervalMs > 0`. */
export function startDataDeletions(): void {
  if (processGlobal.__fynrafinanceDataDeletions || config.dataDeletionsIntervalMs <= 0) return;
  processGlobal.__fynrafinanceDataDeletions = createFynraFinanceDataDeletions();
  processGlobal.__fynrafinanceDataDeletions.start();
}

/** Sprawdza zlecenia od razu, po zdarzeniu `organization.data_deletion.requested`. */
export function wakeDataDeletions(): void {
  processGlobal.__fynrafinanceDataDeletions?.wake();
}
