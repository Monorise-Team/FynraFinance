# API, kontrakty i testy FynraFinance

API FynraFinance działa pod ścieżką `/api/v1/*` na hoście `fynra.monorise.studio` (lokalnie `http://fynra.localhost:3700/api/v1`).

## Standard odpowiedzi i obsługa tras (`apps/web/src/server/api.ts`)

- Każda trasa w `apps/web/src/app/api/v1/**/route.ts` jest opakowana w `route()` z `src/server/api.ts`.
- Każda odpowiedź ma nagłówek `Cache-Control: no-store` i kopertę `{ data, meta: { requestId }, error }` (ADR-0044), z wyjątkiem `204` oraz binarnego pobierania dokumentu.
- Listy stronicowane kursorowo zwracają `meta: { requestId, nextCursor }` (`paginated()`).
- Błędy domenowe rzucane są przez `ApiFailure(status, code, message, details)` ze stałymi kodami `ERROR_CODES` z `@fynrafinance/contracts`: `UNAUTHENTICATED`, `PERMISSION_DENIED`, `PRODUCT_ACCESS_REQUIRED`, `NOT_FOUND`, `VALIDATION_FAILED`, `CONFLICT`, `CATEGORY_IN_USE`, `SELF_APPROVAL_FORBIDDEN`, `EXCHANGE_RATE_REQUIRED`, `PAYLOAD_TOO_LARGE`, `STORAGE_QUOTA_EXCEEDED`, `RATE_LIMITED`, `INTERNAL_ERROR`.
- Błędy `ZodError`, `AuthError`, `PermissionError`, `CoreApiError` i `CoreMachineTokenError` są automatycznie mapowane na spójne kody HTTP i polskie komunikaty.
- Żądania mutujące z ciasteczkiem sesji (bez nagłówka `Authorization`) przechodzą kontrolę `assertSameOrigin` (CSRF).

## Trasy etapu 0, 1b i 1c

| Metoda i ścieżka                                      | Uwierzytelnienie            | Opis                                                                                                                                                                                                                     |
| ----------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/health`                                  | Publiczna                   | Zwraca `{ status: "ok", version }` bez odpytywania bazy i Core.                                                                                                                                                          |
| `GET /api/v1/me`                                      | Sesja BFF (`sessionCookie`) | Profil osoby i firmy oraz pole `apps` (`products`, `portal`, ADR-0118) z Core (`GET /core/v1/me`), a także `capabilities` (`manageSettings` tylko w zakresie całej firmy). Token Bearer dostaje `403 PERMISSION_DENIED`. |
| `GET /api/v1/units`                                   | Sesja BFF (`sessionCookie`) | Aktywne jednostki firmy z Core (`GET /core/v1/units`) oraz `myUnitIds` z katalogu Core (wymaga dostępu do produktu).                                                                                                     |
| `GET /api/v1/expense-categories`                      | Sesja BFF lub Bearer        | Kategorie wydatków (przy pierwszym odczycie w firmie dopisuje gotową listę); `includeInactive=true` tylko z `fynrafinance.settings.manage` w całej firmie.                                                               |
| `POST /api/v1/expense-categories`                     | Sesja BFF lub Bearer        | Tworzenie kategorii (`fynrafinance.settings.manage` w zakresie `ORGANIZATION`).                                                                                                                                          |
| `PATCH /api/v1/expense-categories/{id}`               | Sesja BFF lub Bearer        | Zmiana nazwy, aktywności lub kolejności kategorii (`fynrafinance.settings.manage` w zakresie `ORGANIZATION`).                                                                                                            |
| `DELETE /api/v1/expense-categories/{id}`              | Sesja BFF lub Bearer        | Usunięcie nieużywanej kategorii (`fynrafinance.settings.manage` w zakresie `ORGANIZATION`); używana kategoria zwraca `409 CATEGORY_IN_USE`.                                                                              |
| `GET /api/v1/expenses`                                | Sesja BFF lub Bearer        | Lista wydatków (`scope=mine\|all`, filtry `status`, `unitId` z poddrzewem, `categoryId`, `accountId`, `month=YYYY-MM`, `toComplete=true` dla faktur za Monorise do uzupełnienia, kursor).                                |
| `POST /api/v1/expenses`                               | Sesja BFF lub Bearer        | Utworzenie szkicu (`DRAFT`, wymaga `fynrafinance.expenses.submit`); `ksefNumber` opcjonalny, powtórzony w firmie daje `409`; maks. jedna pozycja VAT w groszach (round-half-up).                                         |
| `GET /api/v1/expenses/{id}`                           | Sesja BFF lub Bearer        | Szczegóły wydatku z pozycjami, dokumentami i historią; wydatek spoza zasięgu zwraca `404 NOT_FOUND` (404 przed 403).                                                                                                     |
| `PATCH /api/v1/expenses/{id}`                         | Sesja BFF lub Bearer        | Edycja przez autora w stanie `DRAFT` lub `REJECTED` (odrzucenie cofa się do `DRAFT` i czyści pola decyzji); w fakturze za Monorise tylko jednostka i kategoria.                                                          |
| `DELETE /api/v1/expenses/{id}`                        | Sesja BFF lub Bearer        | Usunięcie własnego szkicu (`DRAFT`); najpierw kasuje obiekty z magazynu S3, potem wiersz z bazy.                                                                                                                         |
| `POST /api/v1/expenses/{id}/submit`                   | Sesja BFF lub Bearer        | Złożenie kompletnego szkicu (`DRAFT` → `SUBMITTED`); dla walut obcych pobiera kurs NBP z tabeli A (`D - 10`..`D - 1`), a przy awarii NBP składa z `needsExchangeRate: true`.                                             |
| `POST /api/v1/expenses/{id}/withdraw`                 | Sesja BFF lub Bearer        | Wycofanie przez autora (`SUBMITTED` → `DRAFT`).                                                                                                                                                                          |
| `POST /api/v1/expenses/{id}/approve`                  | Sesja BFF lub Bearer        | Akceptacja (`expenses.approve` obejmuje jednostkę wydatku, `SUBMITTED` → `APPROVED`); własny wydatek daje `403 SELF_APPROVAL_FORBIDDEN`.                                                                                 |
| `POST /api/v1/expenses/{id}/reject`                   | Sesja BFF lub Bearer        | Odrzucenie z powodem 1–500 znaków (`expenses.approve` obejmuje jednostkę, `SUBMITTED` → `REJECTED`); własny wydatek daje `403 SELF_APPROVAL_FORBIDDEN`.                                                                  |
| `POST /api/v1/expenses/{id}/settle`                   | Sesja BFF lub Bearer        | Rozliczenie (`entries.manage` obejmuje jednostkę, `APPROVED` → `SETTLED`); waluta obca bez kursu daje `409 EXCHANGE_RATE_REQUIRED`.                                                                                      |
| `PUT /api/v1/expenses/{id}/exchange-rate`             | Sesja BFF lub Bearer        | Ręczny kurs waluty obcej (`entries.manage` obejmuje jednostkę, stan `SUBMITTED` lub `APPROVED`); przelicza kwoty PLN i zapisuje `RATE_CHANGED`.                                                                          |
| `POST /api/v1/expenses/{id}/documents`                | Sesja BFF lub Bearer        | Wysłanie pliku `multipart/form-data` (pole `file`, maks. 25 MB; magiczne bajty PNG/JPEG/WebP/HEIC/PDF) dla autora w stanie `DRAFT` lub `REJECTED`; brak miejsca firmy daje `409 STORAGE_QUOTA_EXCEEDED` (ADR-0121).      |
| `GET /api/v1/expenses/{id}/documents/{documentId}`    | Sesja BFF lub Bearer        | Pobranie dokumentu przez osobę widzącą wydatek (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`).                                           |
| `DELETE /api/v1/expenses/{id}/documents/{documentId}` | Sesja BFF lub Bearer        | Usunięcie dokumentu przez autora w stanie `DRAFT` lub `REJECTED`.                                                                                                                                                        |

## Ustawienia firmy i faktury za Monorise (K-20)

- `GET /api/v1/settings` i `PATCH /api/v1/settings`: `{ monoriseInvoices }`, czyli czy faktury za Monorise same stają się wydatkami. Tylko `settings.manage` w zakresie całej firmy.
- Wydatek ma pola `source`, `ksefNumber`, `correction` i `possibleDuplicate`, a karta dodatkowo powiązane wydatki. Przy fakturze za Monorise `accountId` jest `null`.
- Zasady opisuje [monorise-invoices.md](monorise-invoices.md).

## Koszty pracy i projekty (K-19)

- `GET /api/v1/reports/labor-costs?period=&periodStart=&unitId=`: koszty pracy z HiraHR, wynik po nich i rentowność projektów; `labor_costs.read` i `reports.read` w zakresie całej firmy.
- `GET /api/v1/projects`: projekty z KivoTasks do wyboru, bez zarchiwizowanych; `entries.manage`.
- `PUT /api/v1/expenses/{id}/project`: projekt złożonego wydatku (`entries.manage` obejmuje jednostkę); `projectId: null` usuwa przypisanie. Przychód ma `projectId` w `POST` i `PATCH`.
- Kategoria wydatków ma pole `laborCost`, a `GET /reports/summary` pole `laborCostsExcluded`.
- Zasady opisuje [labor-costs.md](labor-costs.md).

## Trasy etapu 2b i 2c

Wszystkie przez sesję BFF albo token Bearer.

| Metoda i ścieżka                                          | Opis                                                                                                                                                              |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/income-categories`                           | Kategorie przychodów (przy pierwszym odczycie dopisuje gotową listę); `includeInactive=true` tylko z `settings.manage` w całej firmie.                            |
| `POST`, `PATCH`, `DELETE /api/v1/income-categories…`      | Zmiany kategorii przychodów (`settings.manage` w zakresie `ORGANIZATION`); używana kategoria daje `409 CATEGORY_IN_USE`.                                          |
| `GET /api/v1/incomes`                                     | Lista przychodów (filtry `unitId` z poddrzewem, `categoryId`, `month`, kursor); widoczność z `reports.read` albo `entries.manage`.                                |
| `POST /api/v1/incomes`                                    | Dodanie przychodu (`entries.manage` obejmuje jednostkę); kurs NBP z ostatniego dnia roboczego przed datą dokumentu.                                               |
| `GET`, `PATCH`, `DELETE /api/v1/incomes/{id}`             | Karta, zmiana (blokada po `updatedAt`, `409 CONFLICT`) i usunięcie z wpisem `fynrafinance.income.deleted` w dzienniku Core.                                       |
| `PUT /api/v1/incomes/{id}/exchange-rate`                  | Ręczny kurs waluty obcej przychodu (`entries.manage`).                                                                                                            |
| `POST`, `GET`, `DELETE /api/v1/incomes/{id}/documents…`   | Dokumenty przychodu jak w wydatkach; dodaje i usuwa `entries.manage`, pobiera każda osoba widząca przychód; brak miejsca firmy daje `409 STORAGE_QUOTA_EXCEEDED`. |
| `GET /api/v1/budgets?year=`                               | Budżety roku z wykonaniem (`period`, `unitId` z poddrzewem); widoczność z `budgets.read` albo `budgets.manage`.                                                   |
| `POST /api/v1/budgets`                                    | Ustawienie budżetu (`budgets.manage` obejmuje jednostkę); zwraca listę, bo `wholeYear: true` tworzy budżety na cały rok; powtórzony okres daje `409`.             |
| `GET`, `PATCH`, `DELETE /api/v1/budgets/{id}`             | Karta z wydatkami okresu (do 500), zmiana kwoty albo notatki (sprawdza progi na nowo) i usunięcie.                                                                |
| `GET /api/v1/expenses/{id}/budget-impact`                 | Budżety, do których liczy się wydatek, z wykonaniem po akceptacji (tylko budżety widoczne dla osoby).                                                             |
| `GET /api/v1/inbox`, `GET /api/v1/inbox/summary`          | Własna skrzynka (`status=active\|archived`, kursor) i liczba nieprzeczytanych.                                                                                    |
| `PATCH /api/v1/inbox/{id}`, `POST /api/v1/inbox/read-all` | Oznaczenie wpisu jako przeczytanego albo zarchiwizowanego i całej skrzynki jako przeczytanej; cudzy wpis daje `404`.                                              |

## Trasy etapu 3a i 3b

| Metoda i ścieżka                                                 | Opis                                                                                                                                                                                                 |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/reports/summary?period=&periodStart=&unitId=`       | Przychody, koszty, wydatki w akceptacji i wynik netto PLN okresu (miesiąc, kwartał, rok) według jednostek (własne i z zespołami), kategorii i miesięcy; `reports.read`.                              |
| `GET /api/v1/reports/summary.csv?period=&periodStart=&unitId=`   | Te same sumy w jednym płaskim pliku CSV (rodzaj, jednostka, kategoria, miesiąc, netto PLN, pozycje bez kursu), bez koperty JSON.                                                                     |
| `GET /api/v1/exports/accounting?month=&unitId=&settledOnly=true` | ZIP dla biura rachunkowego: `wydatki.csv`, `przychody.csv` i `dokumenty/` (`W-0001 Orlen.pdf`, `P-0001 Beta.pdf`); `entries.manage`, wpis `fynrafinance.accounting_export.created` w dzienniku Core. |

- **Raport:** koszty to wydatki `APPROVED` i `SETTLED`, `SUBMITTED` są w `pendingCostAmount`, przychody wszystkie; okres według daty dokumentu; pozycje w walucie obcej bez kursu nie wliczają się do sum (`missingRateCount`). Zakres `reports.read` z poddrzewem; `unitId` spoza zakresu daje `403`. Dwa zapytania SQL z sumami (`loadReportAggregates` w `reports-service.ts`), drzewo jednostek z migawki uprawnień.
- **Eksport:** wydatki zaakceptowane i rozliczone (z `settledOnly=true` tylko rozliczone) oraz przychody z datą dokumentu w miesiącu, w zakresie `entries.manage` (z `unitId` z poddrzewem). ZIP powstaje strumieniowo przez `fflate` (CSV z kompresją, dokumenty bez ponownej kompresji); najwyżej 2000 dokumentów i 2 GB, większy miesiąc daje `422` z prośbą o wybór jednostki.
- **CSV (`src/server/csv.ts`):** UTF-8 ze znacznikiem BOM, średnik, przecinek w kwotach (`1234,56`), daty `RRRR-MM-DD`, CRLF, jeden wiersz na pozycję dokumentu, przy wydatkach kolumna „Numer KSeF”; tekst wpisany przez osobę zaczynający się od `=`, `+`, `-`, `@` dostaje apostrof (ochrona przed formułą w Excelu). Nazwy jednostek pochodzą z sesji przeglądarki; przez sam token Bearer w pliku zostaje identyfikator jednostki.
- **Termin przechowywania:** karty wydatku i przychodu mają `retainUntil`, czyli 31 grudnia szóstego roku po roku daty dokumentu (`documentRetentionUntil` w `packages/contracts/src/reports.ts`).

Trasy logowania BFF (poza `/api/v1`, bez koperty JSON): `GET /api/auth/sign-in`, `GET /api/auth/callback`, `POST /api/auth/sign-out`.

## Zasady widoczności, kwot i kursów NBP

- **Widoczność wydatku:** autor widzi zawsze własne wydatki (łącznie ze szkicami). Inne osoby widzą wyłącznie wydatki inne niż `DRAFT`, których `unitId` mieści się w sumie zakresów `expenses.read`, `expenses.approve` i `entries.manage`. Fakturę za Monorise zamiast autora prowadzi osoba z `entries.manage` w całej firmie i to ona widzi ją przed złożeniem.
- **Kwoty i waluty:** obsługiwane waluty to `PLN`, `EUR`, `USD`, `GBP`, `CHF`, `CZK`, `SEK`, `NOK`, `DKK`; stawki VAT: `"23"`, `"8"`, `"5"`, `"0"`, `"zw"`, `"np"`, `"oo"`. Wszystkie obliczenia VAT i przeliczenia na grosze PLN używają `Prisma.Decimal` (`ROUND_HALF_UP`), a NIP jest normalizowany do wielkich liter bez spacji i myślników.
- **Kursy NBP (`src/server/nbp-rates.ts`):** kurs dla waluty obcej i daty dokumentu `D` to najnowszy kurs średni tabeli A sprzed `D`. Pamięć `exchange_rates` używana jest wyłącznie przy trafieniu w dokładnie `D - 1`; w przeciwnym razie serwer pyta `{FYNRAFINANCE_NBP_API_URL}/api/exchangerates/rates/A/{code}/{D-10}/{D-1}/?format=json` (limit 5 s) i zapisuje zwrócone kursy przez `createMany({ skipDuplicates: true })`.

## Katalog tras i OpenAPI 3.1

- Jednym źródłem prawdy dla OpenAPI jest `apps/web/src/server/routes.ts` połączony ze schematami Zod z `packages/contracts/src/index.ts`.
- `apps/web/src/server/openapi.ts` generuje deterministyczny dokument OpenAPI 3.1.0 zapisywany w `openapi/fynrafinance-api.json`.
- Po każdej zmianie tras albo schematów uruchom `pnpm openapi`; CI sprawdza aktualność pliku przez `pnpm openapi:check`.
- Testy w `apps/web/test/contract.test.ts` pilnują, aby `openapi/fynrafinance-api.json` pokrywał dokładnie wszystkie pliki `route.ts` pod `apps/web/src/app/api/v1/`, nie miał zerwanych ani nieużywanych schematów i spełniał `checkOpenApiDocument` z `@monorise-team/testing`.

## Kontrakty i klient

- `packages/contracts`: wspólne schematy Zod (`expenses.ts`, `incomes.ts`, `budgets.ts`, `reports.ts`, `labor-costs.ts`, `projects.ts`, `settings.ts`, `pagination.ts`, `index.ts`), `ApiErrorResponse`, `apiSuccessSchema`, `apiListSuccessSchema`, `Health`, `Capabilities`, `Me` oraz `permissions.ts`.
- `packages/client`: `createClient({ baseUrl, getToken, fetch })` z metodami `session`, `units`, `categories`, `expenses` (z `budgetImpact`), `incomeCategories`, `incomes`, `budgets`, `inbox`, `projects`, `reports` (z `laborCosts` i `summaryCsvUrl`) i `exports` (`accountingUrl`), rzucający `ApiError` przy odpowiedziach błędów i błędach sieci.

## Zestawy testów

Testy bez bazy danych (działają z atrapą `createFakeCore` z `@monorise-team/testing`, bez gniazd TCP):

- `packages/contracts/test/contracts.test.ts`: manifest uprawnień, gotowe role, schematy wydatków i kopert.
- `packages/client/test/client.test.ts`: klient HTTP, nagłówki, `FormData`, stronicowanie i mapowanie `ApiError`.
- `apps/web/test/expense-math.test.ts`: liczenie VAT, przeliczenia PLN (`Prisma.Decimal`), okno dat NBP i bajty magiczne plików.
- `apps/web/test/contract.test.ts`: kontrakt produktu Monorise (`defineProductContractTests`, `checkAuthentication`, `checkProductAccess`, spójność OpenAPI 3.1).
- `apps/web/test/api.test.ts`: `/health`, `/me`, `capabilities`, błędy Core, PKCE `/api/auth/sign-in`, ochrona CSRF i odświeżanie po `authz_rev`.
- `apps/web/test/permissions.test.ts`: role, zakresy `ORGANIZATION`/`UNIT`/`RESOURCE`, `PRODUCT_ACCESS_REQUIRED`, pamięć podręczna i 503.
- `apps/web/test/core-machine.test.ts`, `core-registration.test.ts`, `core-resilience.test.ts`: token maszynowy, rejestracja manifestu i ról, ponawianie żądań i stronicowanie katalogu.
- `apps/web/test/event-feed.test.ts`: odbiór zdarzeń z Core, deduplikacja, kursor i konfiguracja `FYNRAFINANCE_EVENT_FEED_INTERVAL_MS`.
- `apps/web/test/hosts.test.ts`, `app-views.test.ts`, `app-links.test.ts`: routing po hoście, parsowanie hashów, logika dostępu w powłoce i linki przełącznika aplikacji.
- `apps/web/test/csv.test.ts`: kwoty z przecinkiem, cudzysłowy i ochrona przed formułą w CSV.

Testy wymagające PostgreSQL: `packages/db/test/rls.test.ts`, `packages/db/test/expenses.test.ts`, `apps/web/test/tenant-isolation.test.ts`, `apps/web/test/expenses-api.test.ts` oraz `apps/web/test/budgets-incomes-api.test.ts` (przychody z wpisem w dzienniku, próg 80% z e-mailem i skrzynką, ponowne działanie progu po zmianie kwoty, odmowy) i `apps/web/test/reports-export-api.test.ts` (sumy raportu w zakresie z poddrzewem, pozycja bez kursu, CSV, ZIP z dokumentami i wpisem w dzienniku, odmowy), a także `packages/db/test/monorise-invoices.test.ts` i `apps/web/test/monorise-invoices.test.ts` (faktury za Monorise: uzupełnienie, korekta, odrzucenie, duplikaty, wyłącznik, ponawianie po awarii).
