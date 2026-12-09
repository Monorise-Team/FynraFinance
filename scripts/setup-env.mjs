#!/usr/bin/env node
/**
 * Ustawienia do pracy lokalnej:
 * - apps/web/.env.local: sekret sesji, baza (rola aplikacji), adresy MonoriseCore, sekret klienta
 *   fynrafinance-web z Core (z pliku, który zapisuje `pnpm oauth:seed` w MonoriseCore), magazyn plików MinIO oraz NBP API,
 * - packages/db/.env: baza dla migracji (właściciel tabel).
 * Istniejących wartości nie zmienia: dopisuje tylko brakujące.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const coreSecretsFile =
  process.env.CORE_OAUTH_SECRETS_FILE ?? join(root, "../MonoriseCore/apps/auth/.data/oauth-clients.json");
const hasCoreSecretsFile = existsSync(coreSecretsFile);
const coreSecret = hasCoreSecretsFile
  ? (JSON.parse(readFileSync(coreSecretsFile, "utf8"))["fynrafinance-web"] ?? "")
  : "";

function ensure(file, header, values) {
  const path = join(root, file);
  const current = existsSync(path) ? readFileSync(path, "utf8") : `${header}\n`;
  const present = new Set(current.split("\n").map((line) => line.split("=")[0]?.trim()));
  const added = Object.entries(values).filter(([key]) => !present.has(key));
  if (added.length) {
    const text = `${current.replace(/\n*$/, "\n")}${added.map(([key, value]) => `${key}=${value}`).join("\n")}\n`;
    writeFileSync(path, text, { mode: 0o600 });
  }
  console.log(added.length ? `${file}: dopisano ${added.map(([key]) => key).join(", ")}` : `${file}: bez zmian`);
  return path;
}

ensure("apps/web/.env.local", "# Tylko lokalnie. Nigdy nie commituj tego pliku.", {
  FYNRAFINANCE_SESSION_SECRET: randomBytes(32).toString("base64url"),
  FYNRAFINANCE_APP_URL: "http://fynrafinance.localhost:3700",
  FYNRAFINANCE_API_URL: "http://fynra.localhost:3700",
  DATABASE_URL: "postgresql://fynra_finance_app:fynra_finance_app@localhost:5438/fynra_finance",
  CORE_AUTH_URL: "http://localhost:3100",
  CORE_API_URL: "http://localhost:3200",
  FYNRAFINANCE_OAUTH_CLIENT_ID: "fynrafinance-web",
  FYNRAFINANCE_OAUTH_CLIENT_SECRET: coreSecret,
  FYNRAFINANCE_S3_ENDPOINT: "http://127.0.0.1:9040",
  FYNRAFINANCE_S3_REGION: "eu-central-1",
  FYNRAFINANCE_S3_BUCKET: "fynra-finance-documents",
  FYNRAFINANCE_S3_FORCE_PATH_STYLE: "true",
  FYNRAFINANCE_S3_ACCESS_KEY_ID: "fynra_finance_storage",
  FYNRAFINANCE_S3_SECRET_ACCESS_KEY: "fynra_finance_storage_local",
  FYNRAFINANCE_NBP_API_URL: "https://api.nbp.pl",
});
ensure("packages/db/.env", "# Tylko lokalnie: właściciel tabel, do migracji.", {
  DATABASE_URL: "postgresql://fynra_finance_owner:fynra_finance_owner@localhost:5438/fynra_finance",
});
if (!hasCoreSecretsFile) {
  console.log(
    `Nie znaleziono pliku sekretów OAuth Core: ${coreSecretsFile}\n` +
      "Jeśli repozytorium (albo git worktree) nie leży obok MonoriseCore, wskaż plik przez CORE_OAUTH_SECRETS_FILE:\n" +
      "  CORE_OAUTH_SECRETS_FILE=/sciezka/do/MonoriseCore/apps/auth/.data/oauth-clients.json pnpm setup:env\n" +
      "Wcześniej uruchom `pnpm oauth:seed` w MonoriseCore (i usuń pusty FYNRAFINANCE_OAUTH_CLIENT_SECRET z apps/web/.env.local).",
  );
} else if (!coreSecret) {
  console.log(
    "Brak sekretu klienta fynrafinance-web: uruchom `pnpm oauth:seed` w MonoriseCore, potem jeszcze raz `pnpm setup:env`\n" +
      "(albo usuń pusty wpis FYNRAFINANCE_OAUTH_CLIENT_SECRET z apps/web/.env.local, żeby skrypt mógł go dopisać).",
  );
}
