import "server-only";
import { BUDGET_PERIOD_LABELS } from "@/app/app/budget-ui";
import { EXPENSE_EVENT_LABELS, EXPENSE_STATUS_LABELS, VAT_RATE_LABELS } from "@/app/app/expense-ui";
import { LABOR_COST_PROJECT_LABELS } from "@/app/app/report-ui";
import { MONORISE_AUTHOR_NAME } from "@fynrafinance/contracts";
import type { HirahrLaborCostProjectRow, HirahrLaborCostUnitRow } from "@monorise-team/events";
import type { ExportColumn, ExportWriter } from "@monorise-team/sdk/exports";
import type {
  BudgetAlertModel,
  BudgetModel,
  ExchangeRateSource,
  ExpenseCategoryModel,
  ExpenseDocumentModel,
  ExpenseEventModel,
  ExpenseLineModel,
  ExpenseModel,
  IncomeCategoryModel,
  IncomeDocumentModel,
  IncomeLineModel,
  IncomeModel,
  KivotasksProjectModel,
  LaborCostMonthModel,
  OrganizationSettingsModel,
  PrismaClient,
  Tx,
  VatRate,
} from "@fynrafinance/db";
import { withCompanyExport } from "@fynrafinance/db";
import { ApiFailure } from "./api";
import { minorToMajor } from "./csv";
import { DB_TO_VAT_RATE, formatDateOnly } from "./expense-math";
import type { FileStorage } from "./file-storage";

/** Tłumaczenia źródła kursu waluty obcej na potrzeby archiwum eksportu. */
const EXCHANGE_RATE_SOURCE_LABELS: Readonly<Record<ExchangeRateSource, string>> = {
  NBP: "Kurs NBP",
  MANUAL: "Kurs ręczny",
};

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const MAX_PATH_SEGMENT_LENGTH = 80;

export interface ExportPeople {
  readonly byEmployee: ReadonlyMap<string, string>;
  readonly byAccount: ReadonlyMap<string, string>;
  readonly employeeIdByAccount: ReadonlyMap<string, string>;
}

export interface TableExportContext {
  readonly db: PrismaClient;
  readonly organizationId: string;
  readonly pageSize: number;
  readonly signal: AbortSignal;
  readonly people: ExportPeople;
  readonly storage: Pick<FileStorage, "getObject">;
}

interface LineAmountRow {
  readonly netAmount: bigint;
  readonly vatAmount: bigint;
  readonly grossAmount: bigint;
  readonly netAmountPln: bigint | null;
  readonly vatAmountPln: bigint | null;
  readonly grossAmountPln: bigint | null;
}

type ExpenseExportRow = ExpenseModel & {
  category: { name: string } | null;
  project: { name: string } | null;
  lines: LineAmountRow[];
};

type ExpenseLineExportRow = ExpenseLineModel & {
  expense: { documentNumber: string | null; currency: string };
};

type ExpenseEventExportRow = ExpenseEventModel & {
  expense: { documentNumber: string | null };
};

type ExpenseDocumentExportRow = ExpenseDocumentModel & {
  expense: { documentNumber: string | null };
};

type IncomeExportRow = IncomeModel & {
  category: { name: string };
  project: { name: string } | null;
  lines: LineAmountRow[];
};

type IncomeLineExportRow = IncomeLineModel & {
  income: { documentNumber: string | null; currency: string };
};

type IncomeDocumentExportRow = IncomeDocumentModel & {
  income: { documentNumber: string | null };
};

type BudgetExportRow = BudgetModel & {
  category: { name: string } | null;
};

type BudgetAlertExportRow = BudgetAlertModel & {
  budget: {
    unitId: string;
    period: BudgetModel["period"];
    periodStart: Date;
    categoryId: string | null;
    category: { name: string } | null;
  };
};

type DocumentWithArchive = {
  readonly archivePath: string | null;
  readonly fileIncluded: boolean;
};

function splitExtension(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { stem: name, ext: "" };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

function truncateSegment(value: string, maxLength: number, preserveExtension: boolean): string {
  if (value.length <= maxLength) return value;
  if (!preserveExtension) {
    return value.slice(0, maxLength).replace(/[. ]+$/g, "") || "-";
  }
  const { stem, ext } = splitExtension(value);
  if (ext.length === 0 || ext.length >= maxLength) {
    return value.slice(0, maxLength).replace(/[. ]+$/g, "") || "-";
  }
  return `${stem.slice(0, maxLength - ext.length).replace(/[. ]+$/g, "")}${ext}`;
}

/**
 * Normalizuje pojedynczy segment ścieżki w archiwum ZIP, żeby nazwy z bazy (np. numer faktury `FV/12/2026`)
 * albo nazwy plików nie tworzyły nieoczekiwanych podkatalogów i pasowały do `normalizePathSegments` z SDK.
 */
export function safePathSegment(raw: string | null | undefined, fallback: string, preserveExtension = false): string {
  let cleaned = "";
  const normalized = (raw ?? "").toWellFormed().normalize("NFC");
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    const char = normalized[i]!;
    if (code <= 0x1f || code === 0x7f || /[\\/:"*?<>|]/.test(char)) {
      cleaned += "-";
    } else {
      cleaned += char;
    }
  }
  cleaned = cleaned
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return fallback;
  }
  if (WINDOWS_RESERVED_NAME.test(cleaned)) {
    cleaned = `_${cleaned}`;
  }
  const truncated = truncateSegment(cleaned, MAX_PATH_SEGMENT_LENGTH, preserveExtension).replace(/[. ]+$/g, "");
  return truncated || fallback;
}

/**
 * Przydziela unikalną ścieżkę pliku w archiwum ZIP (bez względu na wielkość liter). Przy kolizji dopisuje
 * skrócony identyfikator dokumentu przed rozszerzeniem.
 */
export function allocateArchivePath(used: Set<string>, folder: string, fileName: string, docId: string): string {
  const safeName = safePathSegment(fileName, `dokument-${docId.slice(0, 8)}`, true);
  const candidate = `${folder}/${safeName}`;
  const candidateKey = candidate.toLowerCase();
  if (!used.has(candidateKey)) {
    used.add(candidateKey);
    return candidate;
  }

  const { stem, ext } = splitExtension(safeName);
  const shortId = docId.slice(0, 8);
  let attempt = 1;
  for (;;) {
    const suffix = attempt === 1 ? `-${shortId}` : `-${shortId}-${attempt}`;
    const maxStemLength = Math.max(1, MAX_PATH_SEGMENT_LENGTH - ext.length - suffix.length);
    const nextStem = stem.slice(0, maxStemLength).replace(/[. ]+$/g, "") || "dokument";
    const nextPath = `${folder}/${nextStem}${suffix}${ext}`;
    const nextKey = nextPath.toLowerCase();
    if (!used.has(nextKey)) {
      used.add(nextKey);
      return nextPath;
    }
    attempt += 1;
  }
}

function summarizeLineTotals(lines: readonly LineAmountRow[]) {
  if (lines.length === 0) {
    return {
      netAmount: null,
      vatAmount: null,
      grossAmount: null,
      netAmountPln: null,
      vatAmountPln: null,
      grossAmountPln: null,
    };
  }
  let netAmount = 0n;
  let vatAmount = 0n;
  let grossAmount = 0n;
  let netAmountPln = 0n;
  let vatAmountPln = 0n;
  let grossAmountPln = 0n;
  let hasAllPln = true;
  for (const line of lines) {
    netAmount += line.netAmount;
    vatAmount += line.vatAmount;
    grossAmount += line.grossAmount;
    if (line.netAmountPln === null || line.vatAmountPln === null || line.grossAmountPln === null) {
      hasAllPln = false;
    } else {
      netAmountPln += line.netAmountPln;
      vatAmountPln += line.vatAmountPln;
      grossAmountPln += line.grossAmountPln;
    }
  }
  return {
    netAmount,
    vatAmount,
    grossAmount,
    netAmountPln: hasAllPln ? netAmountPln : null,
    vatAmountPln: hasAllPln ? vatAmountPln : null,
    grossAmountPln: hasAllPln ? grossAmountPln : null,
  };
}

function vatRateLabel(rate: VatRate): string {
  return VAT_RATE_LABELS[DB_TO_VAT_RATE[rate]];
}

/** Wiersze stronami, każda w krótkiej transakcji tylko do odczytu. */
async function* readPages<T>(
  read: (tx: Tx, after: T | undefined, take: number) => Promise<T[]>,
  context: TableExportContext,
): AsyncGenerator<T> {
  let after: T | undefined;
  do {
    context.signal.throwIfAborted();
    const page = await withCompanyExport(context.db, context.organizationId, (tx) => read(tx, after, context.pageSize));
    yield* page;
    after = page.length === context.pageSize ? page.at(-1) : undefined;
  } while (after);
}

async function* flatten<T, R>(rows: AsyncIterable<T>, toRows: (row: T) => readonly R[]): AsyncGenerator<R> {
  for await (const row of rows) yield* toRows(row);
}

async function readStreamBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let totalLength = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    totalLength += chunk.byteLength;
  }
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function isMissingObjectError(error: unknown): boolean {
  return error instanceof ApiFailure && error.status === 404;
}

/**
 * Pierwszy przebieg kopiuje pliki dokumentów do ZIP-a jeden po drugim i zapamiętuje ich ścieżki, a drugi zapisuje
 * tabelę. Zmiana numeru dokumentu albo usunięcie pliku w trakcie eksportu nie zmieni więc podanej ścieżki.
 */
async function collectDocumentsAndFiles<T extends { id: string; fileName: string; storageKey: string }>(params: {
  writer: ExportWriter;
  context: TableExportContext;
  rootFolder: string;
  folderDescription: string;
  tableName: string;
  tableDescription: string;
  readBatch: (tx: Tx, after: T | undefined, take: number) => Promise<T[]>;
  folderOf: (row: T) => string;
  columns: readonly ExportColumn<T & DocumentWithArchive>[];
}): Promise<void> {
  const { writer, context, rootFolder, folderDescription, tableName, tableDescription, readBatch, folderOf, columns } =
    params;
  writer.describeFolder(rootFolder, folderDescription);

  const used = new Set<string>();
  const archivePaths = new Map<string, string>();
  for await (const doc of readPages(readBatch, context)) {
    context.signal.throwIfAborted();
    try {
      const stored = await context.storage.getObject(doc.storageKey, { abortSignal: context.signal });
      const data = await readStreamBytes(stored.body);
      const path = allocateArchivePath(used, folderOf(doc), doc.fileName, doc.id);
      await writer.addFile({ path, data });
      archivePaths.set(doc.id, path);
    } catch (error) {
      if (!isMissingObjectError(error)) throw error;
    }
  }

  async function* rowsWithArchive(): AsyncGenerator<T & DocumentWithArchive> {
    for await (const doc of readPages(readBatch, context)) {
      const archivePath = archivePaths.get(doc.id) ?? null;
      yield { ...doc, archivePath, fileIncluded: archivePath !== null };
    }
  }

  await writer.addTable<T & DocumentWithArchive>({
    name: tableName,
    description: tableDescription,
    columns,
    rows: rowsWithArchive(),
  });
}

/** Zapisuje wszystkie tabele z `EXPORTED_MODELS` i pliki dokumentów firmy do archiwum eksportu. */
export async function writeCompanyTables(writer: ExportWriter, context: TableExportContext): Promise<void> {
  const { organizationId, people } = context;
  const accountName = (accountId: string | null) =>
    accountId ? (people.byAccount.get(accountId.toLowerCase()) ?? undefined) : undefined;
  // Faktura za Monorise i wpisy serwera w jej historii nie mają konta (ADR-0127)
  const expensePersonName = (row: Pick<ExpenseModel, "employeeId" | "accountId">) =>
    row.accountId === null
      ? MONORISE_AUTHOR_NAME
      : ((row.employeeId ? people.byEmployee.get(row.employeeId) : undefined) ?? accountName(row.accountId));
  const expensePersonEmployeeId = (row: Pick<ExpenseModel, "employeeId" | "accountId">) =>
    row.employeeId ?? (row.accountId ? people.employeeIdByAccount.get(row.accountId.toLowerCase()) : undefined) ?? null;

  await writer.addTable<ExpenseCategoryModel>({
    name: "kategorie-wydatkow",
    description: "Kategorie wydatków firmy, także wyłączone",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "name", label: "Nazwa", value: (row) => row.name },
      { key: "active", label: "Aktywna", value: (row) => row.active },
      { key: "laborCost", label: "Koszty pracy", value: (row) => row.laborCost },
      { key: "position", label: "Kolejność", value: (row) => row.position },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(
      (tx, after, take) =>
        tx.expenseCategory.findMany({
          where: { organizationId, ...(after && { id: { gt: after.id } }) },
          orderBy: { id: "asc" },
          take,
        }),
      context,
    ),
  });

  await writer.addTable<ExpenseExportRow>({
    name: "wydatki",
    description: "Wydatki firmy ze stanem, osobą, kontrahentem, sumami i rozliczeniem",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "documentNumber", label: "Numer dokumentu", value: (row) => row.documentNumber },
      { key: "documentDate", label: "Data dokumentu", value: (row) => formatDateOnly(row.documentDate) },
      { key: "ksefNumber", label: "Numer KSeF", value: (row) => row.ksefNumber },
      { key: "correction", label: "Korekta faktury", value: (row) => row.correction },
      { key: "status", label: "Stan", value: (row) => EXPENSE_STATUS_LABELS[row.status] },
      { key: "person", label: "Osoba", value: (row) => expensePersonName(row) },
      { key: "personEmployeeId", label: "Identyfikator osoby", value: (row) => expensePersonEmployeeId(row) },
      { key: "accountId", label: "Identyfikator konta autora", value: (row) => row.accountId },
      { key: "unitId", label: "Identyfikator jednostki", value: (row) => row.unitId },
      { key: "category", label: "Kategoria", value: (row) => row.category?.name },
      { key: "categoryId", label: "Identyfikator kategorii", value: (row) => row.categoryId },
      { key: "project", label: "Projekt", value: (row) => row.project?.name },
      { key: "projectId", label: "Identyfikator projektu", value: (row) => row.projectId },
      { key: "merchantName", label: "Kontrahent", value: (row) => row.merchantName },
      { key: "merchantTaxId", label: "NIP kontrahenta", value: (row) => row.merchantTaxId },
      { key: "description", label: "Opis", value: (row) => row.description },
      { key: "currency", label: "Waluta", value: (row) => row.currency },
      { key: "netAmount", label: "Netto", value: (row) => minorToMajor(summarizeLineTotals(row.lines).netAmount) },
      { key: "vatAmount", label: "VAT", value: (row) => minorToMajor(summarizeLineTotals(row.lines).vatAmount) },
      { key: "grossAmount", label: "Brutto", value: (row) => minorToMajor(summarizeLineTotals(row.lines).grossAmount) },
      { key: "exchangeRate", label: "Kurs", value: (row) => row.exchangeRate && Number(row.exchangeRate) },
      { key: "exchangeRateDate", label: "Data kursu", value: (row) => formatDateOnly(row.exchangeRateDate) },
      { key: "exchangeRateTable", label: "Tabela NBP", value: (row) => row.exchangeRateTable },
      {
        key: "exchangeRateSource",
        label: "Źródło kursu",
        value: (row) => row.exchangeRateSource && EXCHANGE_RATE_SOURCE_LABELS[row.exchangeRateSource],
      },
      {
        key: "netAmountPln",
        label: "Netto PLN",
        value: (row) => minorToMajor(summarizeLineTotals(row.lines).netAmountPln),
      },
      {
        key: "vatAmountPln",
        label: "VAT PLN",
        value: (row) => minorToMajor(summarizeLineTotals(row.lines).vatAmountPln),
      },
      {
        key: "grossAmountPln",
        label: "Brutto PLN",
        value: (row) => minorToMajor(summarizeLineTotals(row.lines).grossAmountPln),
      },
      { key: "submittedAt", label: "Data złożenia", value: (row) => row.submittedAt },
      { key: "decidedBy", label: "Kto zdecydował", value: (row) => accountName(row.decidedByAccountId) },
      {
        key: "decidedByAccountId",
        label: "Identyfikator konta osoby, która zdecydowała",
        value: (row) => row.decidedByAccountId,
      },
      { key: "decidedAt", label: "Data decyzji", value: (row) => row.decidedAt },
      { key: "rejectionReason", label: "Powód odrzucenia", value: (row) => row.rejectionReason },
      { key: "settledBy", label: "Kto rozliczył", value: (row) => accountName(row.settledByAccountId) },
      {
        key: "settledByAccountId",
        label: "Identyfikator konta osoby, która rozliczyła",
        value: (row) => row.settledByAccountId,
      },
      { key: "settledAt", label: "Data rozliczenia", value: (row) => row.settledAt },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages<ExpenseExportRow>(
      (tx, after, take) =>
        tx.expense.findMany({
          where: { organizationId, ...(after && { id: { gt: after.id } }) },
          include: {
            category: { select: { name: true } },
            project: { select: { name: true } },
            lines: {
              select: {
                netAmount: true,
                vatAmount: true,
                grossAmount: true,
                netAmountPln: true,
                vatAmountPln: true,
                grossAmountPln: true,
              },
            },
          },
          orderBy: { id: "asc" },
          take,
        }),
      context,
    ),
  });

  await writer.addTable<ExpenseLineExportRow>({
    name: "pozycje-wydatkow",
    description: "Pozycje wydatków z kwotami netto, VAT i brutto w walucie dokumentu i w złotych",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "expenseId", label: "Identyfikator wydatku", value: (row) => row.expenseId },
      { key: "expenseDocumentNumber", label: "Numer dokumentu", value: (row) => row.expense.documentNumber },
      { key: "position", label: "Numer pozycji", value: (row) => row.position },
      { key: "description", label: "Opis", value: (row) => row.description },
      { key: "currency", label: "Waluta", value: (row) => row.expense.currency },
      { key: "netAmount", label: "Netto", value: (row) => minorToMajor(row.netAmount) },
      { key: "vatRate", label: "Stawka VAT", value: (row) => vatRateLabel(row.vatRate) },
      { key: "vatAmount", label: "VAT", value: (row) => minorToMajor(row.vatAmount) },
      { key: "grossAmount", label: "Brutto", value: (row) => minorToMajor(row.grossAmount) },
      { key: "netAmountPln", label: "Netto PLN", value: (row) => minorToMajor(row.netAmountPln) },
      { key: "vatAmountPln", label: "VAT PLN", value: (row) => minorToMajor(row.vatAmountPln) },
      { key: "grossAmountPln", label: "Brutto PLN", value: (row) => minorToMajor(row.grossAmountPln) },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages<ExpenseLineExportRow>(
      (tx, after, take) =>
        tx.expenseLine.findMany({
          where: { organizationId, ...(after && { id: { gt: after.id } }) },
          include: { expense: { select: { documentNumber: true, currency: true } } },
          orderBy: { id: "asc" },
          take,
        }),
      context,
    ),
  });

  await writer.addTable<ExpenseEventExportRow>({
    name: "historia-wydatkow",
    description: "Historia zdarzeń na wydatkach: kto, kiedy i co zrobił",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "expenseId", label: "Identyfikator wydatku", value: (row) => row.expenseId },
      { key: "expenseDocumentNumber", label: "Numer dokumentu", value: (row) => row.expense.documentNumber },
      { key: "type", label: "Zdarzenie", value: (row) => EXPENSE_EVENT_LABELS[row.type] },
      {
        key: "actor",
        label: "Osoba",
        value: (row) => (row.actorAccountId === null ? MONORISE_AUTHOR_NAME : accountName(row.actorAccountId)),
      },
      { key: "actorAccountId", label: "Identyfikator konta osoby", value: (row) => row.actorAccountId },
      { key: "note", label: "Notatka", value: (row) => row.note },
      { key: "createdAt", label: "Data zdarzenia", value: (row) => row.createdAt },
    ],
    rows: readPages<ExpenseEventExportRow>(
      (tx, after, take) =>
        tx.expenseEvent.findMany({
          where: { organizationId, ...(after && { id: { gt: after.id } }) },
          include: { expense: { select: { documentNumber: true } } },
          orderBy: { id: "asc" },
          take,
        }),
      context,
    ),
  });

  await collectDocumentsAndFiles<ExpenseDocumentExportRow>({
    writer,
    context,
    rootFolder: "dokumenty/wydatki",
    folderDescription: "Dokumenty dołączone do wydatków",
    tableName: "dokumenty-wydatkow",
    tableDescription: "Metadane dokumentów wydatków i ich położenie w archiwum",
    readBatch: (tx, after, take) =>
      tx.expenseDocument.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        include: { expense: { select: { documentNumber: true } } },
        orderBy: { id: "asc" },
        take,
      }),
    folderOf: (doc) => `dokumenty/wydatki/${safePathSegment(doc.expense.documentNumber, doc.expenseId)}`,
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "expenseId", label: "Identyfikator wydatku", value: (row) => row.expenseId },
      { key: "expenseDocumentNumber", label: "Numer dokumentu", value: (row) => row.expense.documentNumber },
      { key: "fileName", label: "Nazwa pliku", value: (row) => row.fileName },
      { key: "contentType", label: "Typ pliku", value: (row) => row.contentType },
      { key: "sizeBytes", label: "Rozmiar (bajty)", value: (row) => row.sizeBytes },
      { key: "sha256", label: "SHA-256", value: (row) => row.sha256 },
      {
        key: "uploadedBy",
        label: "Kto dodał",
        value: (row) =>
          row.uploadedByAccountId === null ? MONORISE_AUTHOR_NAME : accountName(row.uploadedByAccountId),
      },
      { key: "uploadedByAccountId", label: "Identyfikator konta osoby", value: (row) => row.uploadedByAccountId },
      { key: "archivePath", label: "Ścieżka w archiwum", value: (row) => row.archivePath },
      { key: "fileIncluded", label: "Plik w archiwum", value: (row) => row.fileIncluded },
      { key: "createdAt", label: "Data dodania", value: (row) => row.createdAt },
    ],
  });

  await writer.addTable<IncomeCategoryModel>({
    name: "kategorie-przychodow",
    description: "Kategorie przychodów firmy, także wyłączone",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "name", label: "Nazwa", value: (row) => row.name },
      { key: "active", label: "Aktywna", value: (row) => row.active },
      { key: "position", label: "Kolejność", value: (row) => row.position },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(
      (tx, after, take) =>
        tx.incomeCategory.findMany({
          where: { organizationId, ...(after && { id: { gt: after.id } }) },
          orderBy: { id: "asc" },
          take,
        }),
      context,
    ),
  });

  await writer.addTable<IncomeExportRow>({
    name: "przychody",
    description: "Przychody firmy z klientem, kategorią, kursem i sumami kwot",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "documentNumber", label: "Numer dokumentu", value: (row) => row.documentNumber },
      { key: "documentDate", label: "Data dokumentu", value: (row) => formatDateOnly(row.documentDate) },
      { key: "unitId", label: "Identyfikator jednostki", value: (row) => row.unitId },
      { key: "category", label: "Kategoria", value: (row) => row.category.name },
      { key: "categoryId", label: "Identyfikator kategorii", value: (row) => row.categoryId },
      { key: "project", label: "Projekt", value: (row) => row.project?.name },
      { key: "projectId", label: "Identyfikator projektu", value: (row) => row.projectId },
      { key: "customerName", label: "Klient", value: (row) => row.customerName },
      { key: "customerTaxId", label: "NIP klienta", value: (row) => row.customerTaxId },
      { key: "description", label: "Opis", value: (row) => row.description },
      { key: "currency", label: "Waluta", value: (row) => row.currency },
      { key: "netAmount", label: "Netto", value: (row) => minorToMajor(summarizeLineTotals(row.lines).netAmount) },
      { key: "vatAmount", label: "VAT", value: (row) => minorToMajor(summarizeLineTotals(row.lines).vatAmount) },
      { key: "grossAmount", label: "Brutto", value: (row) => minorToMajor(summarizeLineTotals(row.lines).grossAmount) },
      { key: "exchangeRate", label: "Kurs", value: (row) => row.exchangeRate && Number(row.exchangeRate) },
      { key: "exchangeRateDate", label: "Data kursu", value: (row) => formatDateOnly(row.exchangeRateDate) },
      { key: "exchangeRateTable", label: "Tabela NBP", value: (row) => row.exchangeRateTable },
      {
        key: "exchangeRateSource",
        label: "Źródło kursu",
        value: (row) => row.exchangeRateSource && EXCHANGE_RATE_SOURCE_LABELS[row.exchangeRateSource],
      },
      {
        key: "netAmountPln",
        label: "Netto PLN",
        value: (row) => minorToMajor(summarizeLineTotals(row.lines).netAmountPln),
      },
      {
        key: "vatAmountPln",
        label: "VAT PLN",
        value: (row) => minorToMajor(summarizeLineTotals(row.lines).vatAmountPln),
      },
      {
        key: "grossAmountPln",
        label: "Brutto PLN",
        value: (row) => minorToMajor(summarizeLineTotals(row.lines).grossAmountPln),
      },
      { key: "createdBy", label: "Kto dodał", value: (row) => accountName(row.createdByAccountId) },
      {
        key: "createdByAccountId",
        label: "Identyfikator konta osoby, która dodała",
        value: (row) => row.createdByAccountId,
      },
      { key: "updatedBy", label: "Kto zmienił", value: (row) => accountName(row.updatedByAccountId) },
      {
        key: "updatedByAccountId",
        label: "Identyfikator konta osoby, która zmieniła",
        value: (row) => row.updatedByAccountId,
      },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages<IncomeExportRow>(
      (tx, after, take) =>
        tx.income.findMany({
          where: { organizationId, ...(after && { id: { gt: after.id } }) },
          include: {
            category: { select: { name: true } },
            project: { select: { name: true } },
            lines: {
              select: {
                netAmount: true,
                vatAmount: true,
                grossAmount: true,
                netAmountPln: true,
                vatAmountPln: true,
                grossAmountPln: true,
              },
            },
          },
          orderBy: { id: "asc" },
          take,
        }),
      context,
    ),
  });

  await writer.addTable<IncomeLineExportRow>({
    name: "pozycje-przychodow",
    description: "Pozycje przychodów z kwotami netto, VAT i brutto w walucie dokumentu i w złotych",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "incomeId", label: "Identyfikator przychodu", value: (row) => row.incomeId },
      { key: "incomeDocumentNumber", label: "Numer dokumentu", value: (row) => row.income.documentNumber },
      { key: "position", label: "Numer pozycji", value: (row) => row.position },
      { key: "description", label: "Opis", value: (row) => row.description },
      { key: "currency", label: "Waluta", value: (row) => row.income.currency },
      { key: "netAmount", label: "Netto", value: (row) => minorToMajor(row.netAmount) },
      { key: "vatRate", label: "Stawka VAT", value: (row) => vatRateLabel(row.vatRate) },
      { key: "vatAmount", label: "VAT", value: (row) => minorToMajor(row.vatAmount) },
      { key: "grossAmount", label: "Brutto", value: (row) => minorToMajor(row.grossAmount) },
      { key: "netAmountPln", label: "Netto PLN", value: (row) => minorToMajor(row.netAmountPln) },
      { key: "vatAmountPln", label: "VAT PLN", value: (row) => minorToMajor(row.vatAmountPln) },
      { key: "grossAmountPln", label: "Brutto PLN", value: (row) => minorToMajor(row.grossAmountPln) },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages<IncomeLineExportRow>(
      (tx, after, take) =>
        tx.incomeLine.findMany({
          where: { organizationId, ...(after && { id: { gt: after.id } }) },
          include: { income: { select: { documentNumber: true, currency: true } } },
          orderBy: { id: "asc" },
          take,
        }),
      context,
    ),
  });

  await collectDocumentsAndFiles<IncomeDocumentExportRow>({
    writer,
    context,
    rootFolder: "dokumenty/przychody",
    folderDescription: "Dokumenty dołączone do przychodów",
    tableName: "dokumenty-przychodow",
    tableDescription: "Metadane dokumentów przychodów i ich położenie w archiwum",
    readBatch: (tx, after, take) =>
      tx.incomeDocument.findMany({
        where: { organizationId, ...(after && { id: { gt: after.id } }) },
        include: { income: { select: { documentNumber: true } } },
        orderBy: { id: "asc" },
        take,
      }),
    folderOf: (doc) => `dokumenty/przychody/${safePathSegment(doc.income.documentNumber, doc.incomeId)}`,
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "incomeId", label: "Identyfikator przychodu", value: (row) => row.incomeId },
      { key: "incomeDocumentNumber", label: "Numer dokumentu", value: (row) => row.income.documentNumber },
      { key: "fileName", label: "Nazwa pliku", value: (row) => row.fileName },
      { key: "contentType", label: "Typ pliku", value: (row) => row.contentType },
      { key: "sizeBytes", label: "Rozmiar (bajty)", value: (row) => row.sizeBytes },
      { key: "sha256", label: "SHA-256", value: (row) => row.sha256 },
      { key: "uploadedBy", label: "Kto dodał", value: (row) => accountName(row.uploadedByAccountId) },
      { key: "uploadedByAccountId", label: "Identyfikator konta osoby", value: (row) => row.uploadedByAccountId },
      { key: "archivePath", label: "Ścieżka w archiwum", value: (row) => row.archivePath },
      { key: "fileIncluded", label: "Plik w archiwum", value: (row) => row.fileIncluded },
      { key: "createdAt", label: "Data dodania", value: (row) => row.createdAt },
    ],
  });

  await writer.addTable<BudgetExportRow>({
    name: "budzety",
    description: "Budżety jednostek firmy na miesiąc, kwartał albo rok w złotych netto",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "unitId", label: "Identyfikator jednostki", value: (row) => row.unitId },
      { key: "category", label: "Kategoria", value: (row) => row.category?.name },
      { key: "categoryId", label: "Identyfikator kategorii", value: (row) => row.categoryId },
      { key: "period", label: "Okres", value: (row) => BUDGET_PERIOD_LABELS[row.period] },
      { key: "periodStart", label: "Początek okresu", value: (row) => formatDateOnly(row.periodStart) },
      { key: "amount", label: "Kwota", value: (row) => minorToMajor(row.amount) },
      { key: "currency", label: "Waluta", value: () => "PLN" },
      { key: "note", label: "Notatka", value: (row) => row.note },
      { key: "createdBy", label: "Kto dodał", value: (row) => accountName(row.createdByAccountId) },
      {
        key: "createdByAccountId",
        label: "Identyfikator konta osoby, która dodała",
        value: (row) => row.createdByAccountId,
      },
      { key: "updatedBy", label: "Kto zmienił", value: (row) => accountName(row.updatedByAccountId) },
      {
        key: "updatedByAccountId",
        label: "Identyfikator konta osoby, która zmieniła",
        value: (row) => row.updatedByAccountId,
      },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages<BudgetExportRow>(
      (tx, after, take) =>
        tx.budget.findMany({
          where: { organizationId, ...(after && { id: { gt: after.id } }) },
          include: { category: { select: { name: true } } },
          orderBy: { id: "asc" },
          take,
        }),
      context,
    ),
  });

  await writer.addTable<BudgetAlertExportRow>({
    name: "ostrzezenia-budzetow",
    description: "Ostrzeżenia o przekroczeniu 80% albo 100% budżetu z kwotami z chwili zdarzenia",
    columns: [
      { key: "id", label: "Identyfikator", value: (row) => row.id },
      { key: "budgetId", label: "Identyfikator budżetu", value: (row) => row.budgetId },
      { key: "unitId", label: "Identyfikator jednostki", value: (row) => row.budget.unitId },
      { key: "category", label: "Kategoria", value: (row) => row.budget.category?.name },
      { key: "categoryId", label: "Identyfikator kategorii", value: (row) => row.budget.categoryId },
      { key: "period", label: "Okres", value: (row) => BUDGET_PERIOD_LABELS[row.budget.period] },
      { key: "periodStart", label: "Początek okresu", value: (row) => formatDateOnly(row.budget.periodStart) },
      { key: "threshold", label: "Próg (%)", value: (row) => row.threshold },
      { key: "spentAmount", label: "Wykonanie", value: (row) => minorToMajor(row.spentAmount) },
      { key: "budgetAmount", label: "Kwota budżetu", value: (row) => minorToMajor(row.budgetAmount) },
      { key: "currency", label: "Waluta", value: () => "PLN" },
      { key: "createdAt", label: "Data ostrzeżenia", value: (row) => row.createdAt },
      { key: "clearedAt", label: "Data wygaszenia", value: (row) => row.clearedAt },
    ],
    rows: readPages<BudgetAlertExportRow>(
      (tx, after, take) =>
        tx.budgetAlert.findMany({
          where: { organizationId, ...(after && { id: { gt: after.id } }) },
          include: {
            budget: {
              select: {
                unitId: true,
                period: true,
                periodStart: true,
                categoryId: true,
                category: { select: { name: true } },
              },
            },
          },
          orderBy: { id: "asc" },
          take,
        }),
      context,
    ),
  });

  await writer.addTable<KivotasksProjectModel>({
    name: "projekty-kivotasks",
    description: "Projekty z KivoTasks używane przy wydatkach, przychodach i kosztach pracy",
    columns: [
      { key: "projectId", label: "Identyfikator projektu", value: (row) => row.projectId },
      { key: "name", label: "Nazwa", value: (row) => row.name },
      { key: "archived", label: "W archiwum", value: (row) => row.archived },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: readPages(
      (tx, after, take) =>
        tx.kivotasksProject.findMany({
          where: { organizationId, ...(after && { projectId: { gt: after.projectId } }) },
          orderBy: { projectId: "asc" },
          take,
        }),
      context,
    ),
  });

  const laborCostMonths = () =>
    readPages<LaborCostMonthModel>(
      (tx, after, take) =>
        tx.laborCostMonth.findMany({
          where: { organizationId, ...(after && { month: { gt: after.month } }) },
          orderBy: { month: "asc" },
          take,
        }),
      context,
    );
  await writer.addTable<LaborCostMonthModel>({
    name: "koszty-pracy",
    description: "Szacunkowe koszty pracy całej firmy w miesiącu, przekazane z HiraHR",
    columns: [
      { key: "month", label: "Miesiąc", value: (row) => row.month },
      { key: "amount", label: "Koszt pracy", value: (row) => minorToMajor(row.amount) },
      { key: "currency", label: "Waluta", value: (row) => row.currency },
      { key: "employeeCount", label: "Liczba osób", value: (row) => row.employeeCount },
      { key: "missingCount", label: "Liczba osób bez danych", value: (row) => row.missingCount },
      { key: "revision", label: "Wersja", value: (row) => row.revision },
      { key: "receivedAt", label: "Data odbioru", value: (row) => row.receivedAt },
    ],
    rows: laborCostMonths(),
  });

  // Kształt wierszy sprawdził już odbiór zdarzenia (`labor-cost-events.ts`)
  await writer.addTable<{ month: string; row: HirahrLaborCostUnitRow }>({
    name: "koszty-pracy-jednostek",
    description: "Koszty pracy jednostek w miesiącu, każda bez jednostek podległych",
    columns: [
      { key: "month", label: "Miesiąc", value: ({ month }) => month },
      { key: "unitId", label: "Identyfikator jednostki", value: ({ row }) => row.unitId },
      { key: "amount", label: "Koszt pracy", value: ({ row }) => minorToMajor(row.amountMinor) },
      { key: "employeeCount", label: "Liczba osób", value: ({ row }) => row.employeeCount },
      { key: "includesSmaller", label: "W tym mniejsze zespoły", value: ({ row }) => row.includesSmaller },
    ],
    rows: flatten(laborCostMonths(), (month) =>
      (month.units as unknown as HirahrLaborCostUnitRow[]).map((row) => ({ month: month.month, row })),
    ),
  });

  await writer.addTable<{ month: string; row: HirahrLaborCostProjectRow }>({
    name: "koszty-pracy-projektow",
    description: "Koszty pracy projektów w miesiącu z czasem pracy z KivoTasks",
    columns: [
      { key: "month", label: "Miesiąc", value: ({ month }) => month },
      { key: "kind", label: "Rodzaj", value: ({ row }) => LABOR_COST_PROJECT_LABELS[row.kind] },
      { key: "projectId", label: "Identyfikator projektu", value: ({ row }) => row.projectId },
      { key: "amount", label: "Koszt pracy", value: ({ row }) => minorToMajor(row.amountMinor) },
      { key: "minutes", label: "Czas pracy (minuty)", value: ({ row }) => row.minutes },
      { key: "employeeCount", label: "Liczba osób", value: ({ row }) => row.employeeCount },
      { key: "includesSmaller", label: "W tym mniejsze projekty", value: ({ row }) => row.includesSmaller },
    ],
    rows: flatten(laborCostMonths(), (month) =>
      (month.projects as unknown as HirahrLaborCostProjectRow[]).map((row) => ({ month: month.month, row })),
    ),
  });

  await writer.addTable<OrganizationSettingsModel>({
    name: "ustawienia-firmy",
    description: "Ustawienia FynraFinance dla całej firmy; pusta tabela oznacza ustawienia domyślne",
    columns: [
      {
        key: "monoriseInvoicesEnabled",
        label: "Faktury za Monorise jako wydatki",
        value: (row) => row.monoriseInvoicesEnabled,
      },
      { key: "createdAt", label: "Data utworzenia", value: (row) => row.createdAt },
      { key: "updatedAt", label: "Ostatnia zmiana", value: (row) => row.updatedAt },
    ],
    rows: await withCompanyExport(context.db, organizationId, (tx) =>
      tx.organizationSettings.findMany({ where: { organizationId } }),
    ),
  });
}
