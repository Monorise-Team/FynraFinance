import "server-only";
import type { SupportAccess } from "@monorise-team/auth";
import type { Session } from "@monorise-team/auth/next";
import { createCoreClient, type CoreClient, type CoreRetryConfig, type CoreRetryOption } from "@monorise-team/sdk";
import { FYNRAFINANCE_PERMISSIONS, type Me } from "@fynrafinance/contracts";
import { ApiFailure } from "./api";
import type { Caller } from "./auth";
import { config } from "./config";
import {
  CORE_DATA_REQUESTS_WRITE_SCOPE,
  CORE_INVOICES_READ_SCOPE,
  CORE_MACHINE_SCOPES,
  CORE_USAGE_REPORT_SCOPE,
  createMachineTokenProvider,
} from "./core-machine";

const getMachineConfig = () => ({
  coreAuthUrl: config.coreAuthUrl,
  coreApiUrl: config.coreApiUrl,
  clientId: config.oauthClientId,
  clientSecret: config.oauthClientSecret,
});

const machineTokenProvider = createMachineTokenProvider({
  getConfig: getMachineConfig,
  scope: CORE_MACHINE_SCOPES,
});

/** Osobny token z samym `core:usage.report` do raportów zużycia miejsca (ADR-0121), poza głównym tokenem. */
const usageTokenProvider = createMachineTokenProvider({
  getConfig: getMachineConfig,
  scope: CORE_USAGE_REPORT_SCOPE,
});

/** Osobny token z samym `core:data_requests.write` do potwierdzania usunięcia danych osoby (ADR-0120). */
const dataRequestsTokenProvider = createMachineTokenProvider({
  getConfig: getMachineConfig,
  scope: CORE_DATA_REQUESTS_WRITE_SCOPE,
});

/** Osobny token z samym `core:invoices.read` do pobierania faktur za Monorise (ADR-0127). */
const invoicesTokenProvider = createMachineTokenProvider({
  getConfig: getMachineConfig,
  scope: CORE_INVOICES_READ_SCOPE,
});

/** Klient Core do pobierania faktur za Monorise (`getProductInvoice`, ADR-0127). Fakturę ponawia kolejka. */
export function getInvoicesCoreClient(): CoreClient {
  return createCoreClient({
    baseUrl: config.coreApiUrl,
    getAccessToken: () => invoicesTokenProvider.getAccessToken(),
    retry: coreRetryOption,
  });
}

/** Klient Core do raportów zużycia miejsca na pliki (`reportProductUsage`, ADR-0121). */
export function getUsageCoreClient(): CoreClient {
  return createCoreClient({
    baseUrl: config.coreApiUrl,
    getAccessToken: () => usageTokenProvider.getAccessToken(),
    retry: coreRetryOption,
  });
}

/**
 * Klient Core API do potwierdzania usunięcia danych osób (ADR-0120). Zakres `core:data_requests.write` ma osobny token,
 * więc jego brak w Core nie odbiera FynraFinance pozostałych uprawnień. Zlecenia ponawia `createPersonRemovals`.
 */
export function getDataRequestsCoreClient(): CoreClient {
  return createCoreClient({
    baseUrl: config.coreApiUrl,
    getAccessToken: () => dataRequestsTokenProvider.getAccessToken(),
  });
}

/**
 * Domyślna polityka ponawiania żądań do Core API przy chwilowych błędach sieci, 429 oraz 502/503/504.
 * Pozwala przetrwać krótkie niedostępności MonoriseCore bez przerywania żądania użytkownika.
 */
export const DEFAULT_CORE_RETRY = {
  attempts: 3,
  baseDelayMs: 200,
  maxDelayMs: 2000,
} as const satisfies CoreRetryConfig;

let coreRetryOption: CoreRetryOption = DEFAULT_CORE_RETRY;

/** Nadpisuje politykę ponawiania żądań do Core API (używane w testach; bez argumentu przywraca domyślną). */
export function setCoreRetryForTests(retry: CoreRetryOption = DEFAULT_CORE_RETRY): void {
  coreRetryOption = retry;
}

/**
 * Klient Core API po stronie serwera z tokenem zalogowanej osoby (`@monorise-team/sdk`).
 * Działa wyłącznie z sesją BFF przeglądarki, bo tylko ona ma token odświeżania pozwalający pobrać
 * token dla odbiorcy Core API (token Bearer wysłany do FynraFinance ma odbiorcę API FynraFinance).
 */
export function createUserCoreClient(session: Session): CoreClient {
  return createCoreClient({
    baseUrl: config.coreApiUrl,
    getAccessToken: () => session.accessToken(config.coreApiUrl),
    retry: coreRetryOption,
  });
}

/**
 * Klient Core API po stronie serwera z tokenem maszynowym produktu (`fynrafinance-web`,
 * zakresy `core:permissions.read core:directory.read core:events.read core:events.publish core:notifications.send core:audit.write`).
 * Służy do pobierania migawki uprawnień, katalogu jednostek i pracowników, odczytu i publikacji
 * zdarzeń w kanale Core oraz wysyłania powiadomień przez `@monorise-team/sdk`.
 */
export function getMachineCoreClient(): CoreClient {
  return createCoreClient({
    baseUrl: config.coreApiUrl,
    getAccessToken: () => machineTokenProvider.getAccessToken(),
    retry: coreRetryOption,
  });
}

/** Czyści pamięć podręczną tokenu maszynowego (używane głównie w testach). */
export function resetMachineCoreTokenCache(): void {
  machineTokenProvider.clear();
  usageTokenProvider.clear();
  dataRequestsTokenProvider.clear();
  invoicesTokenProvider.clear();
}

/**
 * Zwraca osobę, pracownika, firmę i dostępne aplikacje z MonoriseCore (`GET /core/v1/me`),
 * aby nagłówek pokazał np. „Anna Nowak · Acme” oraz przełącznik aplikacji (ADR-0118).
 * Pole `capabilities` dokłada trasa `/api/v1/me` na podstawie migawki uprawnień z Core.
 */
export async function getCurrentProfile(caller: Caller): Promise<Omit<Me, "capabilities">> {
  if (!caller.session) {
    throw new ApiFailure(
      403,
      "PERMISSION_DENIED",
      "Trasa /api/v1/me wymaga sesji przeglądarki (BFF). Klienci z tokenem Bearer pobierają profil bezpośrednio z Core API.",
    );
  }
  if (caller.support) return getSupportProfile(caller, caller.support);
  const core = createUserCoreClient(caller.session);
  const me = await core.getMe();
  const fullName = `${me.employee.firstName} ${me.employee.lastName}`.trim();
  return {
    account: {
      id: me.account.id,
      email: me.account.email,
    },
    employee: {
      id: me.employee.id,
      firstName: me.employee.firstName,
      lastName: me.employee.lastName,
      fullName: fullName || me.account.email,
      jobTitle: me.employee.jobTitle,
    },
    organization: {
      id: me.organization.id,
      name: me.organization.name,
    },
    apps: {
      products: me.apps.products,
      portal: me.apps.portal,
    },
    support: null,
  };
}

/**
 * Profil operatora Monorise w trybie wsparcia (ADR-0119). Core API nie przyjmuje jego tokenu, więc nazwę firmy
 * podaje katalog, a przełącznik aplikacji jest pusty: zgoda dotyczy tylko tej aplikacji.
 */
async function getSupportProfile(caller: Caller, support: SupportAccess): Promise<Omit<Me, "capabilities">> {
  const organization = await getMachineCoreClient().getProductDirectoryOrganization({
    path: { productKey: FYNRAFINANCE_PERMISSIONS.product },
    query: { organizationId: caller.organizationId },
  });
  return {
    account: { id: caller.accountId, email: null },
    employee: {
      id: caller.employeeId,
      firstName: "Zespół",
      lastName: "Monorise",
      fullName: "Zespół Monorise",
      jobTitle: null,
    },
    organization: { id: organization.id, name: organization.name },
    apps: { products: [], portal: false },
    support: { expiresAt: support.expiresAt.toISOString() },
  };
}
