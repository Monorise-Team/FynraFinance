import "server-only";
import { createDb, type PrismaClient } from "@fynrafinance/db";
import { config } from "./config";

const globalForDb = globalThis as unknown as { fynrafinanceDb?: PrismaClient };

/**
 * Baza fynra_finance (PostgreSQL, ADR-0096, ADR-0111). Serwer łączy się rolą fynra_finance_app, więc tabele
 * domenowe z RLS są dostępne wyłącznie przez withUser z @fynrafinance/db (ADR-0037). Jedna pula połączeń
 * na proces, także po przeładowaniu modułów w trybie deweloperskim.
 */
export function getDb(): PrismaClient {
  if (!config.databaseUrl) throw new Error("Brak DATABASE_URL (lokalnie: pnpm setup:env, pnpm db:up, pnpm db:migrate)");
  globalForDb.fynrafinanceDb ??= createDb(config.databaseUrl);
  return globalForDb.fynrafinanceDb;
}
