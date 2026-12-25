import "server-only";
import { Currency, FYNRAFINANCE_PERMISSIONS, MAX_DOCUMENT_BYTES, type ExpenseLine } from "@fynrafinance/contracts";
import { isCompanyRemoved, uuidv7, withOrganizationSystem, type PrismaClient, type Tx } from "@fynrafinance/db";
import { CoreApiError, type ProductInvoice } from "@monorise-team/sdk";
import { config } from "./config";
import { getInvoicesCoreClient } from "./core";
import { listActiveUnits, tryGetOrganizationDirectory } from "./core-directory";
import { CoreMachineTokenError } from "./core-machine";
import { getDb } from "./db";
import {
  buildExpenseDocumentStorageKey,
  computeSha256Hex,
  detectDocumentContentType,
  sanitizeDocumentFileName,
} from "./document-helpers";
import { deleteObjectBestEffort } from "./document-upload";
import { parseDateOnly, VAT_RATE_TO_DB } from "./expense-math";
import {
  formatDocumentDate,
  notifyExpenseSubmitted,
  notifyInvoiceKeeper,
  type ExpenseNotificationExpense,
} from "./expense-notifications";
import { prepareSubmission } from "./expense-submission";
import { putObject } from "./file-storage";
import { readCompanySettings } from "./settings-service";
import { claimStorage, reportStorageChange } from "./storage-limit";

/**
 * Faktury za Monorise jako wydatki (K-20, ADR-0127). Zdarzenie `billing.invoice.created` tylko dopisuje numer faktury
 * do kolejki `monorise_invoice_imports`, a pętla w tle pobiera z Core fakturę i PDF i zapisuje je jako wydatek bez
 * autora. Dzięki kolejce awaria Core albo magazynu plików nie gubi faktury i nie zatrzymuje kanału zdarzeń.
 *
 * Pierwsza faktura czeka jako „Do uzupełnienia”. Następne dostają jednostkę i kategorię poprzedniej i od razu trafiają
 * do akceptacji.
 */

const CORE_TIMEOUT_MS = 10_000;
const PDF_TIMEOUT_MS = 30_000;
const MAX_DESCRIPTION_LENGTH = 1_000;

/** Tyle dni ponawiamy pobranie faktury; potem kolejka ją pomija, żeby nie próbować bez końca. */
export const INVOICE_IMPORT_MAX_AGE_DAYS = 30;

interface QueuedInvoice {
  readonly invoiceId: string;
  readonly organizationId: string;
}

/** Dopisuje fakturę do kolejki w transakcji odbioru zdarzenia. Powtórzone zdarzenie nic nie zmienia. */
export async function enqueueMonoriseInvoice(
  tx: Pick<Tx, "$executeRaw">,
  { invoiceId, organizationId }: QueuedInvoice,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "public"."monorise_invoice_imports" ("invoice_id", "organization_id")
    VALUES (${invoiceId}::uuid, ${organizationId}::uuid)
    ON CONFLICT DO NOTHING`;
}

/**
 * Bierze z kolejki najstarszą fakturę, na którą przyszła pora, i od razu wyznacza termin następnej próby (2 minuty,
 * potem coraz później, najwyżej co 6 godzin). Dwa procesy nigdy nie dostaną tej samej faktury naraz.
 */
async function claimInvoice(db: PrismaClient): Promise<(QueuedInvoice & { readonly expired: boolean }) | null> {
  const [row] = await db.$queryRaw<(QueuedInvoice & { expired: boolean })[]>`
    UPDATE "public"."monorise_invoice_imports"
    SET "attempts" = "attempts" + 1,
        "next_attempt_at" = now() + LEAST(interval '6 hours', interval '2 minutes' * power(2, LEAST("attempts", 10)))
    WHERE "invoice_id" = (
      SELECT "invoice_id" FROM "public"."monorise_invoice_imports"
      WHERE "next_attempt_at" <= now()
      ORDER BY "created_at", "invoice_id"
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING "invoice_id" AS "invoiceId", "organization_id" AS "organizationId",
      "created_at" < now() - make_interval(days => ${INVOICE_IMPORT_MAX_AGE_DAYS}::int) AS "expired"`;
  return row ?? null;
}

/** Czy faktura ma stać się wydatkiem: firma jest i tego chce, a wydatku jeszcze nie ma. */
async function shouldImport(tx: Tx, { organizationId, invoiceId }: QueuedInvoice): Promise<boolean> {
  if (await isCompanyRemoved(tx, organizationId)) return false;
  if (!(await readCompanySettings(tx, organizationId)).monoriseInvoices) return false;
  return (await tx.expense.count({ where: { monoriseInvoiceId: invoiceId } })) === 0;
}

/** Ktoś z firmy złożył już wydatek z tym numerem KSeF, więc drugiego nie dodajemy. */
function isKsefNumberUsed(tx: Tx, ksefNumber: string): Promise<boolean> {
  return tx.expense
    .count({ where: { ksefNumber, status: { notIn: ["DRAFT", "REJECTED"] } } })
    .then((count) => count > 0);
}

/**
 * Jednostka i kategoria nowej faktury: korekta bierze je z poprawianej faktury, a zwykła faktura z tej, którą złożono
 * ostatnio. Jednostka zamknięta w Core i wyłączona kategoria odpadają, a wtedy fakturę uzupełnia osoba.
 */
async function findAssignment(
  tx: Tx,
  invoice: ProductInvoice,
  activeUnitIds: ReadonlySet<string>,
): Promise<{ unitId: string | null; categoryId: string | null }> {
  const select = { unitId: true, categoryId: true, category: { select: { active: true } } } as const;
  const assigned = { source: "MONORISE", unitId: { not: null }, categoryId: { not: null } } as const;
  const correctedIds = correctedInvoiceIds(invoice);
  const corrected =
    correctedIds.length > 0
      ? await tx.expense.findFirst({
          where: { ...assigned, monoriseInvoiceId: { in: correctedIds } },
          select,
          orderBy: [{ documentDate: "desc" }, { id: "desc" }],
        })
      : null;
  const previous =
    corrected ??
    (await tx.expense.findFirst({
      where: { ...assigned, correction: false, submittedAt: { not: null } },
      select,
      orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
    }));
  return {
    unitId: previous?.unitId && activeUnitIds.has(previous.unitId) ? previous.unitId : null,
    categoryId: previous?.category?.active ? previous.categoryId : null,
  };
}

/** Poprawiane faktury, które zna Core. Starsza, sprzed wprowadzenia faktur, ma tam tylko numer. */
function correctedInvoiceIds(invoice: ProductInvoice): string[] {
  return invoice.corrects.map((entry) => entry.invoiceId).filter((id): id is string => id !== null);
}

/** Opis wydatku z danych faktury, np. „Okres od 1.12.2026 do 31.12.2026”. */
export function describeInvoice(
  invoice: Pick<ProductInvoice, "kind" | "corrects" | "correctionReason" | "periodFrom" | "periodTo">,
): string | null {
  const parts: string[] = [];
  if (invoice.kind === "CORRECTION") {
    const numbers = invoice.corrects.map((entry) => entry.number);
    parts.push(`${numbers.length === 1 ? "Korekta faktury" : "Korekta faktur"} ${numbers.join(", ")}`);
    if (invoice.correctionReason) parts.push(`Powód: ${invoice.correctionReason.trim()}`);
  }
  if (invoice.periodFrom && invoice.periodTo) {
    parts.push(`Okres od ${formatDocumentDate(invoice.periodFrom)} do ${formatDocumentDate(invoice.periodTo)}`);
  }
  if (parts.length === 0) return null;
  const text = parts.join(". ");
  return text.length <= MAX_DESCRIPTION_LENGTH ? text : `${text.slice(0, MAX_DESCRIPTION_LENGTH - 1).trimEnd()}…`;
}

/** Pobiera PDF z krótkiego linku Core, najwyżej do rozmiaru dokumentu wydatku. */
async function downloadPdf(url: string, fetchImpl: typeof globalThis.fetch): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(PDF_TIMEOUT_MS) });
  if (!response.ok || !response.body) throw new Error(`Nie udało się pobrać PDF faktury (HTTP ${response.status})`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_DOCUMENT_BYTES) throw new Error("PDF faktury jest za duży");
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (detectDocumentContentType(bytes) !== "application/pdf") throw new Error("Plik faktury nie jest dokumentem PDF");
  return bytes;
}

type InvoiceLine = Pick<ExpenseLine, "id" | "netAmount" | "vatRate" | "vatAmount" | "grossAmount">;

/** Pozycja na każdą stawkę VAT; faktura bez kwot (np. korekta samej nazwy) dostaje jedną pozycję z zerem. */
function invoiceLines(invoice: ProductInvoice): InvoiceLine[] {
  const vatLines =
    invoice.vatLines.length > 0 ? invoice.vatLines : [{ vatRate: "np" as const, netMinor: 0, vatMinor: 0 }];
  return vatLines.map((line) => ({
    id: uuidv7(),
    netAmount: line.netMinor,
    vatRate: line.vatRate,
    vatAmount: line.vatMinor,
    grossAmount: line.netMinor + line.vatMinor,
  }));
}

interface ImportOptions {
  readonly db: PrismaClient;
  readonly fetch: typeof globalThis.fetch;
}

/** Zamienia jedną fakturę na wydatek. Kończy się bez błędu także wtedy, gdy wydatku ma nie być. */
async function importInvoice(queued: QueuedInvoice, { db, fetch }: ImportOptions): Promise<void> {
  const { organizationId, invoiceId } = queued;
  if (!(await withOrganizationSystem(db, organizationId, (tx) => shouldImport(tx, queued)))) return;

  const invoice = await getInvoicesCoreClient().getProductInvoice({
    path: { productKey: FYNRAFINANCE_PERMISSIONS.product, organizationId, invoiceId },
    signal: AbortSignal.timeout(CORE_TIMEOUT_MS),
  });
  const currency = Currency.parse(invoice.currency);
  const units = await listActiveUnits(organizationId);
  const pdf = await downloadPdf(invoice.pdf.url, fetch);
  const lines = invoiceLines(invoice);
  const submission = await prepareSubmission(db, { currency, documentDate: invoice.issueDate, lines });
  const plnByLine = new Map(submission.linePlnUpdates.map((line) => [line.lineId, line]));

  const expenseId = uuidv7();
  const documentId = uuidv7();
  const storageKey = buildExpenseDocumentStorageKey({ organizationId, expenseId, documentId });
  await putObject(storageKey, pdf, "application/pdf");

  let created: ExpenseNotificationExpense | null = null;
  try {
    created = await withOrganizationSystem(db, organizationId, async (tx) => {
      if (!(await shouldImport(tx, queued)) || (await isKsefNumberUsed(tx, invoice.ksefNumber))) return null;
      const { unitId, categoryId } = await findAssignment(tx, invoice, new Set(units.map((unit) => unit.id)));
      const now = new Date();
      const submittedAt = unitId !== null && categoryId !== null ? now : null;
      const eventAt = now.getTime();
      await tx.expense.create({
        data: {
          id: expenseId,
          organizationId,
          source: "MONORISE",
          monoriseInvoiceId: invoice.id,
          ksefNumber: invoice.ksefNumber,
          correction: invoice.kind === "CORRECTION",
          correctedInvoiceIds: correctedInvoiceIds(invoice),
          unitId,
          categoryId,
          merchantName: invoice.seller.name.trim().slice(0, 200).trimEnd(),
          merchantTaxId: invoice.seller.taxId,
          documentNumber: invoice.number.trim().slice(0, 100).trimEnd(),
          documentDate: parseDateOnly(invoice.issueDate),
          description: describeInvoice(invoice),
          currency,
          ...(submittedAt
            ? {
                status: "SUBMITTED" as const,
                submittedAt,
                exchangeRate: submission.exchangeRate,
                exchangeRateDate: submission.exchangeRateDate,
                exchangeRateTable: submission.exchangeRateTable,
                exchangeRateSource: submission.exchangeRateSource,
              }
            : {}),
          lines: {
            create: lines.map((line, index) => {
              const pln = plnByLine.get(line.id)!;
              const toBigInt = (value: number | null) => (value === null || !submittedAt ? null : BigInt(value));
              return {
                id: line.id,
                position: index + 1,
                netAmount: BigInt(line.netAmount),
                vatRate: VAT_RATE_TO_DB[line.vatRate],
                vatAmount: BigInt(line.vatAmount),
                grossAmount: BigInt(line.grossAmount),
                netAmountPln: toBigInt(pln.netAmountPln),
                vatAmountPln: toBigInt(pln.vatAmountPln),
                grossAmountPln: toBigInt(pln.grossAmountPln),
              };
            }),
          },
          events: {
            create: [
              { id: uuidv7(eventAt), type: "CREATED" as const, createdAt: now },
              ...(submittedAt ? [{ id: uuidv7(eventAt + 1), type: "SUBMITTED" as const, createdAt: now }] : []),
            ],
          },
        },
      });
      // Faktura od Monorise wchodzi także po przekroczeniu limitu miejsca (ADR-0127), dlatego bez przydziału
      await claimStorage(tx, organizationId, pdf.byteLength, null);
      const kind = invoice.kind === "CORRECTION" ? "Korekta" : "Faktura";
      await tx.expenseDocument.create({
        data: {
          id: documentId,
          organizationId,
          expenseId,
          fileName: sanitizeDocumentFileName(`${kind} ${invoice.number.replace(/[\\/]+/g, "-")}.pdf`),
          contentType: "application/pdf",
          sizeBytes: pdf.byteLength,
          sha256: computeSha256Hex(pdf),
          storageKey,
        },
      });
      return {
        id: expenseId,
        source: "MONORISE",
        accountId: null,
        unitId,
        merchantName: invoice.seller.name,
        documentDate: invoice.issueDate,
        currency,
        grossAmount: invoice.grossMinor,
        submittedAt: submittedAt?.toISOString() ?? null,
        decidedAt: null,
        rejectionReason: null,
      };
    });
  } finally {
    if (created === null) await deleteObjectBestEffort(storageKey, documentId);
  }
  if (created === null) return;

  reportStorageChange(organizationId);
  if (created.submittedAt !== null) {
    const directory = await tryGetOrganizationDirectory(organizationId);
    await notifyExpenseSubmitted({ organizationId, expense: created, units, directory });
  } else {
    await notifyInvoiceKeeper({ organizationId, expense: created, event: "to-complete" });
  }
}

function describeImportError(error: unknown): string {
  if (error instanceof CoreApiError) return `CoreApiError (HTTP ${error.status}, ${error.code})`;
  if (error instanceof CoreMachineTokenError) return `CoreMachineTokenError (${error.code ?? error.status ?? "sieć"})`;
  return error instanceof Error ? error.message.slice(0, 200) : "nieznany błąd";
}

/** Pobiera po kolei wszystkie faktury, na które przyszła pora. Błąd jednej nie zatrzymuje następnych. */
export async function runMonoriseInvoiceImports(options: Partial<ImportOptions> = {}): Promise<void> {
  const db = options.db ?? getDb();
  const fetch = options.fetch ?? globalThis.fetch;
  for (let queued = await claimInvoice(db); queued !== null; queued = await claimInvoice(db)) {
    const { invoiceId, expired } = queued;
    try {
      await importInvoice(queued, { db, fetch });
    } catch (error) {
      const missing = error instanceof CoreApiError && error.status === 404;
      if (!missing && !expired) {
        console.warn(`[fynrafinance.invoices] Faktura ${invoiceId} wróci do kolejki (${describeImportError(error)}).`);
        continue;
      }
      console.warn(`[fynrafinance.invoices] Pominięto fakturę ${invoiceId} (${describeImportError(error)}).`);
    }
    await db.monoriseInvoiceImport.deleteMany({ where: { invoiceId } });
  }
}

// Strażnik „jedno zadanie na proces” we wspólnym obiekcie procesu (osobne kopie modułów w Next.js, HMR)
const processGlobal = globalThis as typeof globalThis & { __fynrafinanceStopInvoiceImports?: (() => void) | null };

/** Uruchamia pobieranie faktur za Monorise raz na proces, gdy `config.monoriseInvoicesIntervalMs > 0`. */
export function startMonoriseInvoiceImports(): () => void {
  if (processGlobal.__fynrafinanceStopInvoiceImports) return processGlobal.__fynrafinanceStopInvoiceImports;
  const intervalMs = config.monoriseInvoicesIntervalMs;
  if (intervalMs <= 0) return () => {};

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      void runMonoriseInvoiceImports()
        .catch((error: unknown) => {
          console.error("[fynrafinance.invoices] Nieoczekiwany błąd pobierania faktur za Monorise:", error);
        })
        .finally(schedule);
    }, intervalMs);
    timer.unref?.();
  };
  schedule();

  const stop = () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (processGlobal.__fynrafinanceStopInvoiceImports === stop) processGlobal.__fynrafinanceStopInvoiceImports = null;
  };
  processGlobal.__fynrafinanceStopInvoiceImports = stop;
  return stop;
}
