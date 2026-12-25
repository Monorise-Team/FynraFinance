import "server-only";
import { MULTIPART_CONTENT_LENGTH_OVERHEAD_BYTES } from "./document-helpers";

const list = (value: string | undefined, fallback = "") =>
  (value ?? fallback)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

const parseIntervalMs = (value: string | undefined, fallback: number): number => {
  if (value === undefined || value.trim() === "") return fallback;
  const trimmed = value.trim();
  if (!/^(0|[1-9][0-9]*)$/.test(trimmed)) return 0;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : 0;
};

const parseBoolean = (value: string | undefined, fallback: boolean): boolean => {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return fallback;
};

const parsePositiveSafeInt = (value: string | undefined, fallback: number): number => {
  if (value === undefined) return fallback;
  const trimmed = value.trim();
  if (!/^[1-9][0-9]*$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};

/** Limit bufora treści w `apps/web/next.config.ts` (`experimental.proxyClientMaxBodySize: "27mb"`). */
export const PROXY_CLIENT_MAX_BODY_SIZE_BYTES = 27 * 1024 * 1024;

/** Maksymalny bezpieczny limit pojedynczego dokumentu w ramach limitu proxy Next.js. */
export const MAX_ALLOWED_DOCUMENT_MAX_BYTES =
  PROXY_CLIENT_MAX_BODY_SIZE_BYTES - MULTIPART_CONTENT_LENGTH_OVERHEAD_BYTES;

/** Domyślny maksymalny rozmiar pojedynczego dokumentu: 25 MB. */
export const DEFAULT_DOCUMENT_MAX_BYTES = 26_214_400;

/** Domyślny interwał przeliczania zużycia miejsca na pliki (24 h, K-22, ADR-0121). */
export const DEFAULT_STORAGE_USAGE_INTERVAL_MS = 86_400_000;

/** Co ile domyślnie sprawdzać zlecenia usunięcia danych osób (15 sekund, K-26, ADR-0120). */
export const DEFAULT_PERSON_REMOVALS_INTERVAL_MS = 15_000;

/** Co ile domyślnie pytać Core o zlecone eksporty danych firmy (5 minut, K-26, ADR-0120); zwykle budzi je zdarzenie. */
export const DEFAULT_DATA_EXPORTS_INTERVAL_MS = 5 * 60_000;

/** Co ile domyślnie pytać Core o zlecone usunięcia danych firm (5 minut, K-26, ADR-0120); zwykle budzi je zdarzenie. */
export const DEFAULT_DATA_DELETIONS_INTERVAL_MS = 5 * 60_000;

/** Co ile domyślnie sprawdzać kolejkę faktur za Monorise (15 sekund, K-20, ADR-0127). */
export const DEFAULT_MONORISE_INVOICES_INTERVAL_MS = 15_000;

let documentMaxBytesClampWarned = false;

/** Resetuje jednorazowe ostrzeżenie o obcięciu `FYNRAFINANCE_DOCUMENT_MAX_BYTES` (do testów). */
export function resetConfigWarningsForTests(): void {
  documentMaxBytesClampWarned = false;
}

/** Ustawienia serwera ze zmiennych środowiskowych (lokalnie `.env.local`, tworzy go `pnpm setup:env`). */
export const config = {
  /** Baza fynra_finance, rola aplikacji fynra_finance_app (bez omijania RLS). */
  get databaseUrl() {
    return process.env.DATABASE_URL ?? "";
  },
  /** Dodatkowe adresy aplikacji, które mogą wołać API z tokenem. */
  get allowedOrigins() {
    return list(process.env.FYNRAFINANCE_ALLOWED_ORIGINS);
  },

  // ── Logowanie przez MonoriseCore (ADR-0111) ────────────────────────────────────────────────────────
  /** Serwer logowania Core (wystawca tokenów), np. https://auth.monorise.studio. */
  get coreAuthUrl() {
    return process.env.CORE_AUTH_URL ?? "http://localhost:3100";
  },
  /** Core API, np. https://api.monorise.studio. */
  get coreApiUrl() {
    return process.env.CORE_API_URL ?? "http://localhost:3200";
  },
  /** Aplikacja w przeglądarce (BFF), np. https://fynrafinance.monorise.studio. */
  get appUrl() {
    return process.env.FYNRAFINANCE_APP_URL ?? "http://fynrafinance.localhost:3700";
  },
  /** API FynraFinance, odbiorca tokenów z Core, np. https://fynra.monorise.studio. */
  get apiUrl() {
    return process.env.FYNRAFINANCE_API_URL ?? "http://fynra.localhost:3700";
  },
  get oauthClientId() {
    return process.env.FYNRAFINANCE_OAUTH_CLIENT_ID ?? "fynrafinance-web";
  },
  /** Sekret klienta z Core (lokalnie z `pnpm oauth:seed` w MonoriseCore). */
  get oauthClientSecret() {
    return process.env.FYNRAFINANCE_OAUTH_CLIENT_SECRET ?? "";
  },
  /** Sekret szyfrujący sesje (co najmniej 32 znaki); przy wymianie „nowy,stary”. */
  get sessionSecrets() {
    return list(process.env.FYNRAFINANCE_SESSION_SECRET);
  },
  /** Klucze publiczne Core wpisane na stałe (JWKS w JSON) zamiast pobierania z Core: testy. */
  get coreJwks() {
    return process.env.FYNRAFINANCE_CORE_JWKS ?? "";
  },
  /** Interwał odpytywania kanału zdarzeń Core w ms (0 wyłącza; domyślnie 5000, a w testach 0). */
  get eventFeedIntervalMs() {
    const fallback = process.env.NODE_ENV === "test" ? 0 : 5000;
    return parseIntervalMs(process.env.FYNRAFINANCE_EVENT_FEED_INTERVAL_MS, fallback);
  },
  /** Co ile sprawdzać zlecenia usunięcia danych osób w ms (K-26, ADR-0120); `0` wyłącza. */
  get personRemovalsIntervalMs() {
    return parseIntervalMs(process.env.FYNRAFINANCE_PERSON_REMOVALS_INTERVAL_MS, DEFAULT_PERSON_REMOVALS_INTERVAL_MS);
  },
  /** Co ile pytać Core o zlecone eksporty danych firmy w ms (K-26, ADR-0120); `0` wyłącza. */
  get dataExportsIntervalMs() {
    return parseIntervalMs(process.env.FYNRAFINANCE_DATA_EXPORTS_INTERVAL_MS, DEFAULT_DATA_EXPORTS_INTERVAL_MS);
  },
  /** Co ile pytać Core o zlecone usunięcia danych firm w ms (K-26, ADR-0120); `0` wyłącza. */
  get dataDeletionsIntervalMs() {
    return parseIntervalMs(process.env.FYNRAFINANCE_DATA_DELETIONS_INTERVAL_MS, DEFAULT_DATA_DELETIONS_INTERVAL_MS);
  },
  /** Co ile sprawdzać kolejkę faktur za Monorise w ms (K-20, ADR-0127); `0` wyłącza. */
  get monoriseInvoicesIntervalMs() {
    return parseIntervalMs(
      process.env.FYNRAFINANCE_MONORISE_INVOICES_INTERVAL_MS,
      DEFAULT_MONORISE_INVOICES_INTERVAL_MS,
    );
  },

  // ── Kursy walut NBP (etap 1c, ADR-0111) ───────────────────────────────────────────────────────────
  /** Adres bazowy API NBP (domyślnie https://api.nbp.pl). */
  get nbpApiUrl() {
    return (process.env.FYNRAFINANCE_NBP_API_URL?.trim() || "https://api.nbp.pl").replace(/\/+$/, "");
  },

  // ── Magazyn plików zgodny z S3 (etap 1b, ADR-0111) ─────────────────────────────────────────────────
  /** Adres punktu końcowego S3 (pusty = domyślny AWS S3; lokalnie http://127.0.0.1:9040 dla MinIO). */
  get s3Endpoint() {
    return process.env.FYNRAFINANCE_S3_ENDPOINT?.trim() || "";
  },
  /** Region S3 (domyślnie eu-central-1). */
  get s3Region() {
    return process.env.FYNRAFINANCE_S3_REGION?.trim() || "eu-central-1";
  },
  /** Nazwa zasobnika (bucket) na dokumenty wydatków. */
  get s3Bucket() {
    return process.env.FYNRAFINANCE_S3_BUCKET?.trim() || "fynra-finance-documents";
  },
  /** Czy wymuszać adresowanie ścieżkowe S3 (`true` dla lokalnego MinIO, domyślnie `false`). */
  get s3ForcePathStyle() {
    return parseBoolean(process.env.FYNRAFINANCE_S3_FORCE_PATH_STYLE, false);
  },
  /** Statyczny klucz dostępu S3 (oba puste = domyślny łańcuch poświadczeń AWS, np. rola IAM). */
  get s3AccessKeyId() {
    return process.env.FYNRAFINANCE_S3_ACCESS_KEY_ID?.trim() || "";
  },
  /** Statyczny sekret dostępu S3 (oba puste = domyślny łańcuch poświadczeń AWS, np. rola IAM). */
  get s3SecretAccessKey() {
    return process.env.FYNRAFINANCE_S3_SECRET_ACCESS_KEY?.trim() || "";
  },
  /** Maksymalny rozmiar pojedynczego dokumentu w bajtach (domyślnie 25 MB; maks. limit proxy minus narzut multipart). */
  get documentMaxBytes() {
    const configured = parsePositiveSafeInt(process.env.FYNRAFINANCE_DOCUMENT_MAX_BYTES, DEFAULT_DOCUMENT_MAX_BYTES);
    if (configured > MAX_ALLOWED_DOCUMENT_MAX_BYTES) {
      if (!documentMaxBytesClampWarned) {
        documentMaxBytesClampWarned = true;
        console.warn(
          `[fynrafinance.config] FYNRAFINANCE_DOCUMENT_MAX_BYTES (${configured} B) przekracza limit proxy Next.js (${PROXY_CLIENT_MAX_BODY_SIZE_BYTES} B minus narzut multipart); ograniczono do ${MAX_ALLOWED_DOCUMENT_MAX_BYTES} B.`,
        );
      }
      return MAX_ALLOWED_DOCUMENT_MAX_BYTES;
    }
    return configured;
  },
  /** Interwał przeliczania zużycia miejsca na pliki w ms (domyślnie 86400000 = 24 h; 0 wyłącza). */
  get storageUsageIntervalMs() {
    return parseIntervalMs(process.env.FYNRAFINANCE_STORAGE_USAGE_INTERVAL_MS, DEFAULT_STORAGE_USAGE_INTERVAL_MS);
  },
};
