import "server-only";
import { uuidv7 } from "@fynrafinance/db";
import { CoreApiError, type CoreClient } from "@monorise-team/sdk";
import { ApiFailure } from "./api";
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
  /** Tylko identyfikatory, daty, kwoty i nazwa widoku: bez nazw klientów i innych danych osobowych. */
  readonly metadata: Readonly<Record<string, string | number | boolean | null>>;
}

export interface AuditEntryOptions {
  /**
   * Bez wpisu operacja ma się nie udać (odczyty w trybie wsparcia, ADR-0119): awaria Core daje `503`.
   * Ten sam widok można obejrzeć wiele razy, więc każdy taki wpis ma też własny `Idempotency-Key`.
   */
  required?: boolean;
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
 * Działa po zapisaniu zmiany i nie rzuca wyjątku, bo awaria Core nie cofa operacji; inaczej tylko z `required`.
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
      headers: { "Idempotency-Key": `${input.action}:${options.required ? uuidv7() : input.resourceId}` },
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_AUDIT_TIMEOUT_MS),
    });
  } catch (error) {
    warn(
      `[fynrafinance.audit] Nie udało się zapisać wpisu ${input.action} w dzienniku Core (${describeAuditError(error)}).`,
    );
    if (options.required) {
      throw new ApiFailure(
        503,
        "INTERNAL_ERROR",
        "Nie udało się zapisać odczytu w dzienniku firmy, więc dane nie zostały pokazane. Spróbuj ponownie za chwilę.",
      );
    }
  }
}
