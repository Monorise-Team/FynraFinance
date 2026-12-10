import "server-only";
import type { DocumentContentType } from "@fynrafinance/contracts";
import type { NextRequest } from "next/server";
import { ApiFailure } from "./api";
import { config } from "./config";
import {
  buildAttachmentContentDisposition,
  computeSha256Hex,
  detectDocumentContentType,
  formatMaxFileLimitMessage,
  matchesIfNoneMatch,
  MULTIPART_CONTENT_LENGTH_OVERHEAD_BYTES,
  sanitizeDocumentFileName,
} from "./document-helpers";
import { deleteObject, getObject } from "./file-storage";

/** Dokument (zdjęcie albo PDF) odczytany z żądania `multipart/form-data` i sprawdzony po bajtach magicznych. */
export interface ParsedDocumentUpload {
  readonly bytes: Uint8Array;
  readonly contentType: DocumentContentType;
  readonly fileName: string;
  readonly sha256: string;
}

const DOWNLOAD_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
};

async function readBoundedMultipartBody(
  request: NextRequest,
  maxBodyBytes: number,
  maxFileBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const body = request.body;
  if (!body) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawna treść multipart/form-data");
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBodyBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ApiFailure(413, "PAYLOAD_TOO_LARGE", formatMaxFileLimitMessage(maxFileBytes));
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ApiFailure) throw error;
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawna treść multipart/form-data");
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(new ArrayBuffer(totalBytes));
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/**
 * Odczytuje jedną część `file` z żądania `multipart/form-data` z limitem rozmiaru (domyślnie 25 MB)
 * i sprawdza typ pliku po bajtach magicznych (PNG, JPEG, WebP, HEIC, PDF).
 */
export async function parseDocumentUpload(request: NextRequest): Promise<ParsedDocumentUpload> {
  const maxBytes = config.documentMaxBytes;
  const maxBodyBytes = maxBytes + MULTIPART_CONTENT_LENGTH_OVERHEAD_BYTES;

  const rawContentLength = request.headers.get("content-length");
  if (rawContentLength !== null) {
    const parsedLength = Number(rawContentLength.trim());
    if (Number.isFinite(parsedLength) && parsedLength > maxBodyBytes) {
      throw new ApiFailure(413, "PAYLOAD_TOO_LARGE", formatMaxFileLimitMessage(maxBytes));
    }
  }

  const rawContentType = request.headers.get("content-type") ?? "";
  if (!rawContentType.toLowerCase().includes("multipart/form-data")) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Oczekiwano żądania multipart/form-data");
  }

  const bodyBytes = await readBoundedMultipartBody(request, maxBodyBytes, maxBytes);

  let formData: FormData;
  try {
    formData = await new Response(bodyBytes, { headers: { "content-type": rawContentType } }).formData();
  } catch {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawna treść multipart/form-data");
  }

  const allEntries = [...formData.entries()];
  const fileEntries = allEntries.filter(([name]) => name === "file");
  if (fileEntries.length !== 1 || allEntries.length !== 1) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "file", message: "Żądanie musi zawierać dokładnie jedną część o nazwie file" },
    ]);
  }

  const filePart = fileEntries[0]![1];
  if (typeof filePart === "string" || typeof filePart.arrayBuffer !== "function") {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "file", message: "Pole file musi zawierać plik" },
    ]);
  }

  if (filePart.size <= 0) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "file", message: "Plik nie może być pusty" },
    ]);
  }
  if (filePart.size > maxBytes) {
    throw new ApiFailure(413, "PAYLOAD_TOO_LARGE", formatMaxFileLimitMessage(maxBytes));
  }

  const bytes = new Uint8Array(await filePart.arrayBuffer());
  if (bytes.byteLength <= 0) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "file", message: "Plik nie może być pusty" },
    ]);
  }
  if (bytes.byteLength > maxBytes) {
    throw new ApiFailure(413, "PAYLOAD_TOO_LARGE", formatMaxFileLimitMessage(maxBytes));
  }

  const contentType = detectDocumentContentType(bytes);
  if (!contentType) {
    throw new ApiFailure(422, "VALIDATION_FAILED", "Niepoprawne dane", [
      { field: "file", message: "Dozwolone są wyłącznie pliki PNG, JPEG, WebP, HEIC oraz PDF" },
    ]);
  }

  const rawFileName = "name" in filePart && typeof filePart.name === "string" ? filePart.name : "";
  return {
    bytes,
    contentType,
    fileName: sanitizeDocumentFileName(rawFileName),
    sha256: computeSha256Hex(bytes),
  };
}

/** Zwraca zawartość dokumentu z magazynu jako załącznik z nagłówkami bezpieczeństwa (albo `304` przy zgodnym ETag). */
export async function streamDocumentDownload(
  doc: {
    readonly storageKey: string;
    readonly sha256: string;
    readonly sizeBytes: number;
    readonly contentType: string;
    readonly fileName: string;
  },
  request: NextRequest,
): Promise<Response> {
  const etag = `"${doc.sha256}"`;
  if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ...DOWNLOAD_SECURITY_HEADERS, ETag: etag } });
  }

  const object = await getObject(doc.storageKey, { abortSignal: request.signal });
  const contentLength = object.contentLength ?? doc.sizeBytes;
  return new Response(object.body, {
    status: 200,
    headers: {
      ...DOWNLOAD_SECURITY_HEADERS,
      "Content-Type": doc.contentType,
      "Content-Length": String(contentLength),
      "Content-Disposition": buildAttachmentContentDisposition(doc.fileName),
      ETag: etag,
    },
  });
}

/** Usuwa obiekt dokumentu z magazynu; błąd zapisuje w logu bez danych pliku i nie przerywa operacji. */
export async function deleteObjectBestEffort(storageKey: string, documentId: string): Promise<void> {
  try {
    await deleteObject(storageKey);
  } catch (error) {
    const label = error instanceof Error ? error.name : "UnknownError";
    console.warn(`[fynrafinance.documents] Nie udało się usunąć obiektu dokumentu ${documentId} (${label}).`);
  }
}
