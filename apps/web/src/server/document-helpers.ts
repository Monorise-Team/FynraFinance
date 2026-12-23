import { createHash } from "node:crypto";
import type { DocumentContentType } from "@fynrafinance/contracts";

/** Zapas na nagłówki i granice `multipart/form-data` przy wstępnej kontroli `Content-Length` (64 KiB). */
export const MULTIPART_CONTENT_LENGTH_OVERHEAD_BYTES = 64 * 1024;

/** Maksymalna długość nazwy pliku w jednostkach kodu UTF-16 (zgodna z CHECK 1–255 w bazie). */
export const MAX_DOCUMENT_FILE_NAME_LENGTH = 255;

/** Domyślna nazwa pliku, gdy oczyszczona nazwa okaże się pusta. */
export const FALLBACK_DOCUMENT_FILE_NAME = "dokument";

/**
 * Rozpoznaje dozwolony typ MIME dokumentu wydatku wyłącznie po bajtach magicznych
 * (ignoruje rozszerzenie i nagłówek od klienta): PNG, JPEG, WebP, HEIC oraz PDF.
 * Wszystko inne zwraca `null`.
 */
export function detectDocumentContentType(bytes: Uint8Array): DocumentContentType | null {
  // PDF: %PDF-
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return "application/pdf";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // WebP: RIFF + 4 bajty rozmiaru + WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  // HEIC: kontener ISO BMFF z pudełkiem `ftyp` (bajty 4..7) i marką heic/heix/hevc/hevx/heim/heis/hevm/hevs
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const heicBrands = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"]);
    const majorBrand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!);
    if (heicBrands.has(majorBrand)) {
      return "image/heic";
    }
    const boxSize = Math.min(
      bytes.length,
      ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0,
    );
    for (let offset = 16; offset + 4 <= boxSize; offset += 4) {
      const brand = String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);
      if (heicBrands.has(brand)) {
        return "image/heic";
      }
    }
  }

  return null;
}

function isDisallowedFileNameChar(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x061c ||
    (code >= 0x200b && code <= 0x200f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
  );
}

function truncateUtf16Safe(value: string, maxCodeUnits: number): string {
  if (value.length <= maxCodeUnits) return value;
  let end = maxCodeUnits;
  const lastCode = value.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return value.slice(0, end).trimEnd();
}

/**
 * Oczyszcza nazwę pliku od użytkownika (ścieżki, znaki sterujące/bidi, długość do 255 UTF-16).
 */
export function sanitizeDocumentFileName(rawName: string): string {
  let name = rawName.toWellFormed().normalize("NFC");
  const lastSeparator = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  if (lastSeparator !== -1) {
    name = name.slice(lastSeparator + 1);
  }

  let cleaned = "";
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (!isDisallowedFileNameChar(code)) {
      cleaned += name[i]!;
    }
  }

  let result = cleaned.replace(/\s+/g, " ").trim();
  while (result.startsWith(".")) {
    result = result.replace(/^\.+/, "").trim();
  }
  result = truncateUtf16Safe(result, MAX_DOCUMENT_FILE_NAME_LENGTH);
  return result.length > 0 ? result : FALLBACK_DOCUMENT_FILE_NAME;
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value.toWellFormed()).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Buduje nagłówek `Content-Disposition: attachment` z bezpiecznym wariantem ASCII oraz `filename*` UTF-8.
 */
export function buildAttachmentContentDisposition(fileName: string): string {
  const safeName = fileName.toWellFormed();
  let asciiFallback = "";
  for (const ch of safeName) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || code > 0x7e || ch === '"' || ch === "\\") {
      asciiFallback += "_";
    } else {
      asciiFallback += ch;
    }
  }
  if (!asciiFallback) {
    asciiFallback = FALLBACK_DOCUMENT_FILE_NAME;
  }
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeRfc5987(safeName)}`;
}

/** Oblicza skrót SHA-256 (64 małe znaki szesnastkowe) zawartości pliku. */
export function computeSha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Prefiks obiektów dokumentów wydatków firmy w magazynie S3. */
export function expenseDocumentsPrefix(organizationId: string): string {
  return `expenses/${organizationId}/`;
}

/** Prefiks obiektów dokumentów przychodów firmy w magazynie S3. */
export function incomeDocumentsPrefix(organizationId: string): string {
  return `incomes/${organizationId}/`;
}

/** Wszystkie prefiksy plików firmy w magazynie S3 (usuwane przy końcu umowy). */
export function companyDocumentStoragePrefixes(organizationId: string): readonly [string, string] {
  return [expenseDocumentsPrefix(organizationId), incomeDocumentsPrefix(organizationId)];
}

/**
 * Buduje klucz obiektu w magazynie S3 zgodny z ograniczeniem `expense_documents_storage_key_check` w bazie:
 * `expenses/<organizationId>/<expenseId>/<documentId>`.
 */
export function buildExpenseDocumentStorageKey(params: {
  organizationId: string;
  expenseId: string;
  documentId: string;
}): string {
  return `${expenseDocumentsPrefix(params.organizationId)}${params.expenseId}/${params.documentId}`;
}

/**
 * Buduje klucz obiektu w magazynie S3 zgodny z ograniczeniem `income_documents_storage_key_check` w bazie:
 * `incomes/<organizationId>/<incomeId>/<documentId>`.
 */
export function buildIncomeDocumentStorageKey(params: {
  organizationId: string;
  incomeId: string;
  documentId: string;
}): string {
  return `${incomeDocumentsPrefix(params.organizationId)}${params.incomeId}/${params.documentId}`;
}

/** Zwraca ścieżkę API do pobierania zawartości dokumentu wydatku. */
export function expenseDocumentDownloadUrl(expenseId: string, documentId: string): string {
  return `/api/v1/expenses/${encodeURIComponent(expenseId)}/documents/${encodeURIComponent(documentId)}`;
}

/** Formatuje komunikat błędu 409 `STORAGE_QUOTA_EXCEEDED` z limitem firmy w GB. */
export function formatStorageLimitMessage(limitBytes: number): string {
  const limit = new Intl.NumberFormat("pl-PL", { maximumFractionDigits: 2 }).format(limitBytes / 1024 ** 3);
  return `Firma wykorzystała miejsce na pliki (${limit} GB). Usuń niepotrzebne pliki albo poproś Ownera o więcej miejsca.`;
}

/** Formatuje komunikat błędu 413 `PAYLOAD_TOO_LARGE` z limitem rozmiaru pliku w MB. */
export function formatMaxFileLimitMessage(maxFileBytes: number): string {
  const mb = maxFileBytes / (1024 * 1024);
  if (Number.isInteger(mb)) {
    return `Plik jest większy niż ${mb} MB`;
  }
  const formatted = new Intl.NumberFormat("pl-PL", {
    maximumFractionDigits: mb >= 0.1 ? 1 : 3,
  }).format(mb);
  return `Plik jest większy niż ${formatted} MB`;
}

/** Sprawdza nagłówek `If-None-Match` (porównanie słabe RFC 9110). */
export function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (!trimmed) return false;
  if (trimmed === "*") return true;
  const normalizedTarget = etag.startsWith("W/") ? etag.slice(2) : etag;
  for (const rawPart of trimmed.split(",")) {
    const part = rawPart.trim();
    if (!part) continue;
    const candidate = part.startsWith("W/") ? part.slice(2) : part;
    if (candidate === normalizedTarget) {
      return true;
    }
  }
  return false;
}
