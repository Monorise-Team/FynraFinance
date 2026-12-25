# Baza danych FynraFinance

FynraFinance korzysta z bazy PostgreSQL 17 i Prisma 7 w paczce `packages/db` (`@fynrafinance/db`, ADR-0096). Lokalnie baza działa w Dockerze na porcie `5438` (kontener `fynra-finance-postgres-1`), żeby nie kolidować z Core (`5433`), AvenMail (`5434`) i TimoTime (`5435`).

## Role i bazy (`docker/postgres-init.sql`)

- **`fynra_finance_owner`**: właściciel baz `fynra_finance` oraz `fynra_finance_test`, uruchamia migracje (`packages/db/.env`, `pnpm db:migrate`).
- **`fynra_finance_app`**: rola aplikacji (`apps/web/.env.local`), nie jest właścicielem tabel, nie ma `SUPERUSER` ani `BYPASSRLS`. Ma `USAGE` na schematach `public` i `auth` oraz `SELECT, INSERT, UPDATE, DELETE` na tabelach (z wyłączeniem `public._prisma_migrations`, na której uprawnienia są cofnięte).

## Tabele w etapie 0 (`packages/db/prisma/schema.prisma`)

Początkowa migracja (`packages/db/prisma/migrations/20261126200000_init/migration.sql`) zakłada wyłącznie tabele techniczne etapu 0 i infrastrukturę RLS:

| Tabela               | Schemat  | RLS | Przeznaczenie                                                                                                                                |
| -------------------- | -------- | --- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessions`           | `auth`   | Nie | Zaszyfrowane sesje przeglądarki (BFF, `@monorise-team/auth`). Serwer szuka ich po skrócie identyfikatora z ciasteczka przed poznaniem firmy. |
| `event_feed_cursors` | `public` | Nie | Ostatni przetworzony numer `sequence` dla kanału zdarzeń Core (`id = "core"`). Bez danych firmowych.                                         |
| `processed_events`   | `public` | Nie | Deduplikacja zdarzeń `(consumer, event_id)` dla odbiorcy `@monorise-team/events`. Bez danych firmowych.                                      |

## Funkcje pomocnicze RLS i `withUser`

Migracja początkowa definiuje dwie stabilne funkcje SQL odczytujące zmienne lokalne transakcji:

- `public.current_organization_id() RETURNS uuid` (czyta `app.organization_id`),
- `public.current_account_id() RETURNS uuid` (czyta `app.account_id`).

Po stronie TypeScript ustawia je wyłącznie `withUser(db, actor, fn)` w `packages/db/src/index.ts`:

- waliduje format UUID w `actor.organizationId` i `actor.accountId` przed otwarciem transakcji,
- uruchamia `SELECT set_config('app.organization_id', ..., true), set_config('app.account_id', ..., true)` wewnątrz `db.$transaction`,
- po zakończeniu transakcji zmienne znikają i nie przeciekają na inne połączenia z puli.

Zadania w tle bez osoby używają `withOrganizationSystem(db, organizationId, fn)`: ustawia tylko firmę, więc polityki wymagające konta odmawiają.

## Firmy z dokumentami (`20261222220000_document_organizations`)

`public.document_organizations` (K-22, ADR-0121) ma tylko identyfikatory firm, które dodały dokument, bez danych firmowych i bez RLS. Wpis powstaje w transakcji dodania dokumentu. Przeliczenie zużycia miejsca raz na dobę bierze z niej firmy, a sumę plików każdej z nich liczy przez `withOrganizationSystem`, czyli pod jej RLS.

## Faktury za Monorise (`20261225200000_monorise_invoices`)

Wydatek ze źródłem `MONORISE` tworzy tylko serwer w transakcji bez osoby (`withOrganizationSystem`), a wyzwalacze `guard_expense_source` i `guard_expense_line` pilnują, żeby nikt nie zmienił danych z faktury. `organization_settings` ma RLS firmy. `monorise_invoice_imports` ma tylko identyfikatory i daty, więc jest bez RLS, jak `processed_events`. Testy: `packages/db/test/monorise-invoices.test.ts`, zasady: [monorise-invoices.md](monorise-invoices.md).

## Koszty pracy i projekty (`20261225230000_labor_costs`)

`kivotasks_projects`, `labor_cost_months` i `labor_cost_parts` mają RLS firmy. Zapisuje je tylko serwer w transakcji bez osoby, a transakcja osoby może je najwyżej czytać. Kto widzi sumy i nazwy projektów, sprawdza API. Test: `apps/web/test/labor-costs.test.ts`, zasady: [labor-costs.md](labor-costs.md).

## Zasady dla nowych tabel (od etapu 1)

1. Edytuj `packages/db/prisma/schema.prisma` i wygeneruj nową migrację (`pnpm --filter @fynrafinance/db exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script`) do nowego katalogu w `packages/db/prisma/migrations/`.
2. Każda tabela z danymi osób albo firm musi dostać w tej samej migracji:
   - `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;`
   - `ALTER TABLE ... FORCE ROW LEVEL SECURITY;`
   - polityki `USING` i `WITH CHECK` korzystające z `public.current_organization_id()` (oraz ewentualnie `public.current_account_id()` lub zakresu jednostek/zasobów).
3. Dodaj testy izolacji w `packages/db/test/rls.test.ts` i `apps/web/test/tenant-isolation.test.ts` (`checkTenantIsolation` z `@monorise-team/testing`).
4. Zmiany w strukturze bazy scalamy dopiero po zgodzie właściciela projektu.

## Testy bazy

- `packages/db/test/rls.test.ts`: sprawdza uprawnienia roli `fynra_finance_app`, zachowanie `withUser` i funkcji RLS na tabeli tymczasowej z `ENABLE` + `FORCE ROW LEVEL SECURITY`, tabele techniczne oraz odmowę dostępu do `public._prisma_migrations`.
- `apps/web/test/tenant-isolation.test.ts`: sprawdza separację między firmami przez `checkTenantIsolation` z `@monorise-team/testing`.
- Oba pliki wymagają działającego PostgreSQL (`pnpm db:up && pnpm db:migrate`).
