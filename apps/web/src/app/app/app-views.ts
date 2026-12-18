import type { Capabilities } from "@fynrafinance/client";

export type AppView =
  "myExpenses" | "expenses" | "incomes" | "budgets" | "reports" | "inbox" | "settings" | "appearance";

export const VIEW_HASHES: Record<AppView, string> = {
  myExpenses: "#moje-wydatki",
  expenses: "#wydatki",
  incomes: "#przychody",
  budgets: "#budzety",
  reports: "#raporty",
  inbox: "#skrzynka",
  settings: "#ustawienia",
  appearance: "#wyglad",
};

export const DEFAULT_NO_ACCESS_MESSAGE =
  "FynraFinance nie jest włączony dla Twojego konta. Poproś Ownera firmy o dostęp.";

export const AUTH_ERROR_MESSAGES: Record<string, string> = {
  expired: "Sesja logowania wygasła. Spróbuj zalogować się ponownie.",
  denied: "Logowanie zostało przerwane.",
  unavailable: "Serwer logowania Monorise jest chwilowo niedostępny.",
  failed: "Nie udało się dokończyć logowania. Spróbuj ponownie.",
};

/**
 * Zwraca komunikat blokady, gdy konto nie ma dostępu do FynraFinance. Własne wydatki osoba widzi bez ról,
 * więc do korzystania z aplikacji wystarcza dostęp do produktu (ADR-0111).
 * Zwraca `null`, gdy osoba może korzystać z aplikacji.
 */
export function resolveAccessDenialMessage(capabilities: Capabilities): string | null {
  if (!capabilities.hasProductAccess) {
    return DEFAULT_NO_ACCESS_MESSAGE;
  }
  return null;
}

/**
 * Zamienia fragment adresu (`#moje-wydatki`, `#wydatki`, `#przychody`, `#budzety`, `#raporty`, `#skrzynka`, `#ustawienia`,
 * `#wyglad`) na aktywny widok aplikacji. Nieznany albo pusty fragment wraca do widoku „Moje wydatki”.
 */
export function parseViewFromHash(hash: string): AppView {
  const normalized = hash.trim().toLowerCase();
  const match = (Object.entries(VIEW_HASHES) as [AppView, string][]).find(([, value]) => value === normalized);
  return match ? match[0] : "myExpenses";
}

/** Czy osoba widzi przychody (podgląd raportów albo księgowanie). */
export function canSeeIncomes(capabilities: Capabilities): boolean {
  return capabilities.readReports || capabilities.manageEntries;
}

/** Czy osoba widzi budżety (podgląd albo ustawianie). */
export function canSeeBudgets(capabilities: Capabilities): boolean {
  return capabilities.readBudgets || capabilities.manageBudgets;
}

/** Usuwa przedrostek `/app` (przepisanie na hoście aplikacji), zapytanie i fragment ze ścieżki. */
export function normalizeAppPathname(pathname: string): string {
  const clean = pathname.split("?")[0]?.split("#")[0] ?? "/";
  if (clean === "/app" || clean === "/app/") return "/";
  if (clean.startsWith("/app/")) return clean.slice(4);
  return clean || "/";
}

/** Bezpieczny adres powrotu po zalogowaniu: tylko ścieżka w tej aplikacji, nigdy `//host`. */
export function sanitizeReturnTo(pathname: string, search = ""): string {
  const normalized = normalizeAppPathname(pathname);
  if (!normalized.startsWith("/") || normalized.startsWith("//")) {
    return "/";
  }
  return search ? `${normalized}${search.startsWith("?") ? search : `?${search}`}` : normalized;
}

/** Adres przełączenia konta w Core: zachowuje bieżącą ścieżkę, parametry (bez `auth_error`) i fragment widoku. */
export function switchAccountHref(pathname: string, search = "", hash = ""): string {
  const normalized = normalizeAppPathname(pathname);
  const isSafePath = normalized.startsWith("/") && !normalized.startsWith("//");
  let returnTo = "/";
  if (isSafePath) {
    const params = new URLSearchParams(search);
    params.delete("auth_error");
    const safeHash = hash.startsWith("#") ? hash : "";
    returnTo = `${sanitizeReturnTo(pathname, params.toString())}${safeHash}`;
  }
  return `/api/auth/sign-in?prompt=select_account&returnTo=${encodeURIComponent(returnTo)}`;
}
