import "server-only";
import {
  AccountingExportQuery,
  FYNRAFINANCE_PERMISSIONS,
  MONORISE_AUTHOR_NAME,
  MAX_EXPORT_DOCUMENT_BYTES,
  MAX_EXPORT_DOCUMENTS,
  type ExpenseStatus,
} from "@fynrafinance/contracts";
import { uuidv7, withUser, type Prisma } from "@fynrafinance/db";
import { scopeOf, type PermissionSnapshot } from "@monorise-team/permissions";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { ApiFailure } from "./api";
import { recordAuditEntry } from "./audit-log";
import type { Caller } from "./auth";
import {
  expandUnitSubtree,
  tryGetOrganizationDirectory,
  tryGetOrganizationUnitNames,
  type OrganizationDirectory,
} from "./core-directory";
import { csvAmount, csvDocument, csvText, csvValue } from "./csv";
import { getDb } from "./db";
import { buildAttachmentContentDisposition } from "./document-helpers";
import { DB_TO_VAT_RATE, formatDateOnly, formatRatePl, monthDateRange } from "./expense-math";
import { scopeCoversUnit } from "./expenses-access";
import { getObject } from "./file-storage";
import { assertProductAccess, getPermissionSnapshot } from "./permissions";

const KEYS = FYNRAFINANCE_PERMISSIONS.keys;

const EXPENSE_STATUS_LABELS: Readonly<Partial<Record<ExpenseStatus, string>>> = {
  APPROVED: "Zaakceptowany",
  SETTLED: "Rozliczony",
};

const EXTENSION_BY_TYPE: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
};

/** Jednostki objęte eksportem (`entries.manage`); `null`: bez ograniczenia (cała firma). */
function resolveExportUnits(snapshot: PermissionSnapshot, unitId: string | null): string[] | null {
  const scope = scopeOf(snapshot, KEYS["entries.manage"]);
  if (scope.type === "NONE") {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do eksportu dla biura rachunkowego");
  }
  if (!unitId) return scope.type === "ORGANIZATION" ? null : [...scope.unitIds];
  if (!scopeCoversUnit(scope, unitId)) {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do eksportu tej jednostki");
  }
  const subtree = expandUnitSubtree(unitId, snapshot.units);
  return scope.type === "ORGANIZATION" ? subtree : subtree.filter((id) => scope.unitIds.includes(id));
}

/** Nazwa pliku bez znaków niedozwolonych w ZIP-ie i systemach plików, np. „Orlen S.A.”. */
function safeFileStem(raw: string | null): string {
  const cleaned = (raw ?? "")
    // eslint-disable-next-line no-control-regex -- usuwamy znaki sterujące z nazw plików
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 60)
    .trim();
  return cleaned || "dokument";
}

function extensionOf(fileName: string, contentType: string): string {
  const match = /\.([a-z0-9]{1,5})$/i.exec(fileName);
  return match ? match[1]!.toLowerCase() : (EXTENSION_BY_TYPE[contentType] ?? "bin");
}

interface ExportDocument {
  readonly path: string;
  readonly storageKey: string;
  readonly sizeBytes: number;
}

/** Ścieżki dokumentów pozycji w folderze `dokumenty`, np. `W-0007 Orlen.pdf`, `W-0007 Orlen (2).jpg`. */
function documentPaths(
  code: string,
  partyName: string | null,
  documents: readonly { fileName: string; contentType: string; storageKey: string; sizeBytes: number }[],
): ExportDocument[] {
  const stem = `${code} ${safeFileStem(partyName)}`;
  return documents.map((doc, index) => ({
    path: `dokumenty/${stem}${index === 0 ? "" : ` (${index + 1})`}.${extensionOf(doc.fileName, doc.contentType)}`,
    storageKey: doc.storageKey,
    sizeBytes: doc.sizeBytes,
  }));
}

function personName(accountId: string | null, directory: OrganizationDirectory | null): string | null {
  if (!accountId) return null;
  return directory?.peopleByAccount.get(accountId.toLowerCase())?.fullName ?? null;
}

function vatLabel(rate: keyof typeof DB_TO_VAT_RATE): string {
  const value = DB_TO_VAT_RATE[rate];
  return /^\d+$/.test(value) ? `${value}%` : value;
}

function rateFields(row: {
  currency: string;
  exchangeRate: Prisma.Decimal | null;
  exchangeRateDate: Date | null;
  exchangeRateTable: string | null;
}): string[] {
  if (row.currency === "PLN" || !row.exchangeRate) return ["", "", ""];
  return [
    csvValue(formatRatePl(row.exchangeRate)),
    csvValue(formatDateOnly(row.exchangeRateDate)),
    csvText(row.exchangeRateTable),
  ];
}

const LINE_ORDER = { orderBy: { position: "asc" } } satisfies Prisma.ExpenseLineFindManyArgs;
const DOCUMENT_ORDER = {
  orderBy: [{ createdAt: "asc" }, { id: "asc" }],
} satisfies Prisma.ExpenseDocumentFindManyArgs;

const EXPENSE_HEADER = [
  "Lp.",
  "Kod",
  "Data dokumentu",
  "Numer dokumentu",
  "Numer KSeF",
  "Kontrahent",
  "NIP kontrahenta",
  "Jednostka",
  "Kategoria",
  "Opis",
  "Osoba",
  "Stan",
  "Waluta",
  "Netto",
  "Stawka VAT",
  "VAT",
  "Brutto",
  "Kurs",
  "Data kursu",
  "Tabela NBP",
  "Netto PLN",
  "VAT PLN",
  "Brutto PLN",
  "Akceptacja (osoba)",
  "Data akceptacji",
  "Data rozliczenia",
  "Pliki",
  "Identyfikator",
];

const INCOME_HEADER = [
  "Lp.",
  "Kod",
  "Data dokumentu",
  "Numer dokumentu",
  "Klient",
  "NIP klienta",
  "Jednostka",
  "Kategoria",
  "Opis",
  "Waluta",
  "Netto",
  "Stawka VAT",
  "VAT",
  "Brutto",
  "Kurs",
  "Data kursu",
  "Tabela NBP",
  "Netto PLN",
  "VAT PLN",
  "Brutto PLN",
  "Dodane przez",
  "Pliki",
  "Identyfikator",
];

interface ZipTextEntry {
  readonly kind: "text";
  readonly path: string;
  readonly text: string;
}
interface ZipObjectEntry {
  readonly kind: "object";
  readonly path: string;
  readonly storageKey: string;
}
type ZipEntry = ZipTextEntry | ZipObjectEntry;

/**
 * Plik ZIP tworzony strumieniowo: pliki CSV z kompresją, dokumenty (już skompresowane zdjęcia i PDF)
 * bez ponownej kompresji, czytane z magazynu po kolei, więc nie trafiają w całości do pamięci.
 */
async function* zipChunks(entries: readonly ZipEntry[], mtime: Date): AsyncGenerator<Uint8Array> {
  const queue: Uint8Array[] = [];
  let failure: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) failure = error;
    else queue.push(chunk);
  });
  const fail = () => {
    if (failure) throw failure;
  };

  for (const entry of entries) {
    if (entry.kind === "text") {
      const file = new ZipDeflate(entry.path, { level: 6 });
      file.mtime = mtime;
      zip.add(file);
      file.push(new TextEncoder().encode(entry.text), true);
    } else {
      const file = new ZipPassThrough(entry.path);
      file.mtime = mtime;
      zip.add(file);
      const object = await getObject(entry.storageKey);
      for await (const chunk of object.body) {
        file.push(chunk, false);
        fail();
        while (queue.length > 0) yield queue.shift()!;
      }
      file.push(new Uint8Array(0), true);
    }
    fail();
    while (queue.length > 0) yield queue.shift()!;
  }
  zip.end();
  fail();
  while (queue.length > 0) yield queue.shift()!;
}

function streamOf(chunks: AsyncGenerator<Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (error) {
        console.warn(`[fynrafinance.export] Przerwano eksport (${error instanceof Error ? error.name : "błąd"}).`);
        controller.error(error);
      }
    },
    async cancel() {
      await chunks.return(undefined);
    },
  });
}

/**
 * `GET /exports/accounting`: miesiąc dla biura rachunkowego jako ZIP z `wydatki.csv`, `przychody.csv`
 * i folderem `dokumenty`. Wydatki zaakceptowane i rozliczone (albo tylko rozliczone) oraz przychody
 * z datą dokumentu w miesiącu, w jednostkach objętych `entries.manage`. Każdy eksport ma wpis w dzienniku Core.
 */
export async function exportAccountingMonth(caller: Caller, searchParams: URLSearchParams): Promise<Response> {
  const snapshot = await getPermissionSnapshot(caller);
  assertProductAccess(snapshot);
  // Odmowa bez `entries.manage` przed walidacją zapytania i przed bazą (kontrakt produktu).
  if (scopeOf(snapshot, KEYS["entries.manage"]).type === "NONE") {
    throw new ApiFailure(403, "PERMISSION_DENIED", "Brak uprawnienia do eksportu dla biura rachunkowego");
  }
  const query = AccountingExportQuery.parse(Object.fromEntries(searchParams.entries()));
  const unitIds = resolveExportUnits(snapshot, query.unitId ?? null);
  const settledOnly = query.settledOnly === "true";
  const statuses: ExpenseStatus[] = settledOnly ? ["SETTLED"] : ["APPROVED", "SETTLED"];
  const { start, end } = monthDateRange(query.month);
  const unitWhere = unitIds === null ? {} : { unitId: { in: unitIds } };

  const [directory, unitNames] = await Promise.all([
    tryGetOrganizationDirectory(caller.organizationId),
    tryGetOrganizationUnitNames(caller),
  ]);
  const { expenses, incomes } = await withUser(getDb(), caller, async (tx) => {
    const [expenseRows, incomeRows] = await Promise.all([
      tx.expense.findMany({
        where: { status: { in: statuses }, documentDate: { gte: start, lt: end }, ...unitWhere },
        include: { lines: LINE_ORDER, documents: DOCUMENT_ORDER, category: { select: { name: true } } },
        orderBy: [{ documentDate: "asc" }, { documentNumber: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      }),
      tx.income.findMany({
        where: { documentDate: { gte: start, lt: end }, ...unitWhere },
        include: { lines: LINE_ORDER, documents: DOCUMENT_ORDER, category: { select: { name: true } } },
        orderBy: [{ documentDate: "asc" }, { documentNumber: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      }),
    ]);
    return { expenses: expenseRows, incomes: incomeRows };
  });

  const documentsCount =
    expenses.reduce((sum, row) => sum + row.documents.length, 0) +
    incomes.reduce((sum, row) => sum + row.documents.length, 0);
  const documentBytes =
    expenses.reduce((sum, row) => sum + row.documents.reduce((acc, doc) => acc + doc.sizeBytes, 0), 0) +
    incomes.reduce((sum, row) => sum + row.documents.reduce((acc, doc) => acc + doc.sizeBytes, 0), 0);
  if (documentsCount > MAX_EXPORT_DOCUMENTS || documentBytes > MAX_EXPORT_DOCUMENT_BYTES) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Eksport jest za duży", [
      {
        field: "unitId",
        message: `Miesiąc ma ${documentsCount} dokumentów. Wybierz jednostkę, żeby pobrać mniejsze części (najwyżej ${MAX_EXPORT_DOCUMENTS} dokumentów i 2 GB).`,
      },
    ]);
  }

  const unitName = (unitId: string | null) => (unitId ? (unitNames.get(unitId) ?? unitId) : null);
  const zipDocuments: ExportDocument[] = [];

  const expenseRows: string[][] = [];
  expenses.forEach((row, index) => {
    const code = `W-${String(index + 1).padStart(4, "0")}`;
    const docs = documentPaths(code, row.merchantName, row.documents);
    zipDocuments.push(...docs);
    const files = docs.map((doc) => doc.path.slice("dokumenty/".length)).join(", ");
    for (const line of row.lines) {
      expenseRows.push([
        csvValue(index + 1),
        csvValue(code),
        csvValue(formatDateOnly(row.documentDate)),
        csvText(row.documentNumber),
        csvText(row.ksefNumber),
        csvText(row.merchantName),
        csvText(row.merchantTaxId),
        csvText(unitName(row.unitId)),
        csvText(row.category?.name ?? null),
        csvText(line.description ?? row.description),
        csvText(row.accountId === null ? MONORISE_AUTHOR_NAME : personName(row.accountId, directory)),
        csvValue(EXPENSE_STATUS_LABELS[row.status] ?? row.status),
        csvValue(row.currency),
        csvAmount(line.netAmount),
        csvValue(vatLabel(line.vatRate)),
        csvAmount(line.vatAmount),
        csvAmount(line.grossAmount),
        ...rateFields(row),
        csvAmount(line.netAmountPln),
        csvAmount(line.vatAmountPln),
        csvAmount(line.grossAmountPln),
        csvText(personName(row.decidedByAccountId, directory)),
        csvValue(row.decidedAt ? formatDateOnly(row.decidedAt) : null),
        csvValue(row.settledAt ? formatDateOnly(row.settledAt) : null),
        csvText(files),
        csvValue(row.id),
      ]);
    }
  });

  const incomeRows: string[][] = [];
  incomes.forEach((row, index) => {
    const code = `P-${String(index + 1).padStart(4, "0")}`;
    const docs = documentPaths(code, row.customerName, row.documents);
    zipDocuments.push(...docs);
    const files = docs.map((doc) => doc.path.slice("dokumenty/".length)).join(", ");
    for (const line of row.lines) {
      incomeRows.push([
        csvValue(index + 1),
        csvValue(code),
        csvValue(formatDateOnly(row.documentDate)),
        csvText(row.documentNumber),
        csvText(row.customerName),
        csvText(row.customerTaxId),
        csvText(unitName(row.unitId)),
        csvText(row.category.name),
        csvText(line.description ?? row.description),
        csvValue(row.currency),
        csvAmount(line.netAmount),
        csvValue(vatLabel(line.vatRate)),
        csvAmount(line.vatAmount),
        csvAmount(line.grossAmount),
        ...rateFields(row),
        csvAmount(line.netAmountPln),
        csvAmount(line.vatAmountPln),
        csvAmount(line.grossAmountPln),
        csvText(personName(row.createdByAccountId, directory)),
        csvText(files),
        csvValue(row.id),
      ]);
    }
  });

  const entries: ZipEntry[] = [
    { kind: "text", path: "wydatki.csv", text: csvDocument(EXPENSE_HEADER, expenseRows) },
    { kind: "text", path: "przychody.csv", text: csvDocument(INCOME_HEADER, incomeRows) },
    ...zipDocuments.map((doc): ZipObjectEntry => ({ kind: "object", path: doc.path, storageKey: doc.storageKey })),
  ];

  await recordAuditEntry({
    organizationId: caller.organizationId,
    action: "fynrafinance.accounting_export.created",
    resourceType: "accounting_export",
    resourceId: uuidv7(),
    actorAccountId: caller.accountId,
    metadata: {
      month: query.month,
      unitId: query.unitId ?? null,
      settledOnly,
      expensesCount: expenses.length,
      incomesCount: incomes.length,
      documentsCount,
    },
  });

  const fileName = `fynrafinance-${query.month}.zip`;
  return new Response(streamOf(zipChunks(entries, new Date())), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": buildAttachmentContentDisposition(fileName),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
