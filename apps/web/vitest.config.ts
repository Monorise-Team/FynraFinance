import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // Moduły tylko dla serwera: w testach nie ma podziału na klienta i serwer
      "server-only": fileURLToPath(new URL("./test/server-only.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    env: {
      // Prawdziwy PostgreSQL (pnpm db:up && pnpm db:migrate albo usługa w CI), rola aplikacji z RLS
      DATABASE_URL:
        process.env.FYNRAFINANCE_TEST_APP_DATABASE_URL ??
        "postgresql://fynra_finance_app:fynra_finance_app@localhost:5438/fynra_finance_test",
      FYNRAFINANCE_SESSION_SECRET: "sekret-sesji-tylko-do-testow-ma-ponad-32-znaki",
      FYNRAFINANCE_OAUTH_CLIENT_SECRET: "sekret-klienta-tylko-do-testow",
    },
  },
});
