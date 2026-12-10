import "server-only";
import { CoreApiError, type CoreClient } from "@monorise-team/sdk";
import { getMachineCoreClient } from "./core";
import { CoreMachineTokenError } from "./core-machine";

/** Krótki limit czasu dla wpisu w dzienniku Core (ms), żeby awaria Core nie blokowała odpowiedzi API. */
export const DEFAULT_AUDIT_TIMEOUT_MS = 3_000;

export interface AuditEntryInput {
  readonly organizationId: string;
  /** Akcja z prefiksem produktu, np. `fynrafinance.income.deleted`. */
  readonly action: `fynrafinance.${string}`;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly actorAccountId: string;
  /** Tylko identyfikatory, daty i kwoty: bez nazw klientów i innych danych osobowych. */
  readonly metadata: Readonly<Record<string, string | number | boolean | null>>;
}

export interface AuditEntryOptions {
  core?: Pick<CoreClient, "createProductAuditEntry">;
  timeoutMs?: number;
  warn?: (message: string) => void;
}

function describeAuditError(error: unknown): string {
  if (error instanceof CoreApiError) {
    return `CoreApiError (HTTP ${error.status}, ${error.code}, requestId=${error.requestId})`;
  }
  if (error instanceof CoreMachineTokenError) return "CoreMachineTokenError";
  return error instanceof Error ? error.name : "UnknownError";
}

/**
 * Wpis FynraFinance we wspólnym dzienniku zdarzeń firmy w Core (ADR-0105), widoczny w Portalu.
 * Działa po zapisaniu zmiany i nigdy nie rzuca wyjątku: awaria Core nie cofa operacji.
 */
export async function recordAuditEntry(input: AuditEntryInput, options: AuditEntryOptions = {}): Promise<void> {
  const core = options.core ?? getMachineCoreClient();
  const warn = options.warn ?? ((message: string) => console.warn(message));
  try {
    await core.createProductAuditEntry({
      path: { organizationId: input.organizationId },
      body: {
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        actorAccountId: input.actorAccountId,
        metadata: { ...input.metadata },
      },
      headers: { "Idempotency-Key": `${input.action}:${input.resourceId}` },
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_AUDIT_TIMEOUT_MS),
    });
  } catch (error) {
    warn(
      `[fynrafinance.audit] Nie udało się zapisać wpisu ${input.action} w dzienniku Core (${describeAuditError(error)}).`,
    );
  }
}
