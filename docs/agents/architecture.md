# Architektura FynraFinance

FynraFinance to finanse firmy Monorise w przeglądarce, wzorowane zakresem funkcji na Pleo i Spendesk dopasowanych do polskich realiów (ADR-0111). Na razie działa tylko w przeglądarce; aplikacja na komputer w Tauri 2 dojdzie po podstawach, aplikacji na telefon nie będzie. Układ repozytorium powtarza HiraHR i KivoTasks (ADR-0096).

Core jest źródłem tożsamości, pracowników, jednostek i przełożonych; jednostki Core są miejscami powstawania kosztów. FynraFinance przechowuje tylko dane finansowe (kategorie, wydatki, przychody, budżety, dokumenty) powiązane z kontem, pracownikiem i jednostką Core i nie kopiuje struktury firmy (ADR-0030). Kwoty zawsze w groszach jako liczby całkowite.

## Układ przestrzeni roboczej

| Katalog                         | Rola                                                                                                                                                                              |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`                      | Jedna aplikacja Next.js (lokalnie port `3700`): strona produktu i API `/api/v1` na `fynra.*`, aplikacja w przeglądarce na `fynrafinance.*`.                                       |
| `packages/contracts`            | Schematy Zod, typy odpowiedzi API (`{ data, meta, error }`, `Capabilities`, `Me`), manifest uprawnień (`FYNRAFINANCE_PERMISSIONS`) i gotowe role (`FYNRAFINANCE_ROLE_TEMPLATES`). |
| `packages/client`               | Typowany klient HTTP API FynraFinance dla przeglądarki (`createClient`, `ApiError`).                                                                                              |
| `packages/db`                   | Schemat Prisma 7, migracje PostgreSQL, klient bazy (`createDb`), `uuidv7` i pomocnik RLS `withUser`.                                                                              |
| `openapi/fynrafinance-api.json` | Opis OpenAPI 3.1 generowany deterministycznie z katalogu ścieżek i schematów Zod.                                                                                                 |

## Routing według hosta (`apps/web/src/proxy.ts` i `src/lib/hosts.ts`)

- `fynra.monorise.studio` (lokalnie `fynra.localhost:3700`): wyświetla stronę produktu (`src/app/(site)/`) oraz udostępnia API `/api/v1/*`. Ścieżki `/app` i `/app/*` na tym hoście zwracają `404`.
- `fynrafinance.monorise.studio` (lokalnie `fynrafinance.localhost:3700`): przepisuje wszystkie ścieżki poza `/api/*` pod `/app/*` (`src/app/app/`). Lista hostów aplikacji może być nadpisana zmienną `FYNRAFINANCE_APP_HOSTS`.
- Żądania wstępne CORS (`OPTIONS /api/*`) przepuszczają wyłącznie adresy z `FYNRAFINANCE_ALLOWED_ORIGINS`.

## Logowanie i integracja z MonoriseCore

- **Sesja przeglądarki (BFF, ADR-0050):** `apps/web/src/server/auth.ts` tworzy instancję `createWebAuth` z `@monorise-team/auth/next` dla klienta `fynrafinance-web` i obu zasobów (`FYNRAFINANCE_API_URL` oraz `CORE_API_URL`). Sesje trafiają do `auth.sessions` (`src/server/sessions.ts`), a tokeny są zaszyfrowane kluczem `FYNRAFINANCE_SESSION_SECRET`.
- **Trasy logowania:** `/api/auth/sign-in`, `/api/auth/callback`, `/api/auth/sign-out`.
- **Tożsamość żądania:** wyłącznie `requireUser(request)` w `src/server/auth.ts`. Zwraca `Caller` (`organizationId`, `accountId`, `employeeId`, `context`, `session`, `token`).
- **Klient Core SDK (`src/server/core.ts` i `src/server/core-machine.ts`):**
  - `createUserCoreClient(session)`: wywołania w imieniu zalogowanej osoby (`GET /core/v1/me` dla `GET /api/v1/me`, w tym pole `apps` z listą dostępnych aplikacji, ADR-0118).
  - `getMachineCoreClient()`: token maszynowy OAuth 2.1 (`client_credentials`, zakresy `core:permissions.read core:directory.read core:events.read core:events.publish core:notifications.send core:audit.write`), buforowany do 30 s przed wygaśnięciem z pojedynczym odświeżaniem w locie (`single-flight`).
  - Oba klienty ponawiają żądania przy krótkich błędach sieci i statusach `429`, `502`, `503`, `504` (`DEFAULT_CORE_RETRY`: 3 próby, 200 do 2000 ms). Przy trwałej awarii serwer odmawia bezpiecznie kodem `503` (fail-closed).
- **Dziennik Core (`src/server/audit-log.ts`, ADR-0105):** `recordAuditEntry` zapisuje wpis `fynrafinance.*` przez `POST /core/v1/organizations/{organizationId}/audit-log` (zakres `core:audit.write`, limit 3 s, klucz idempotencji `akcja:zasób`). Metadane bez danych osobowych; błąd Core trafia tylko do logu. Na razie `fynrafinance.income.deleted` przy usunięciu przychodu i `fynrafinance.accounting_export.created` przy eksporcie dla biura.
- **E-maile o wydatkach (`src/server/expense-notifications.ts`, kategoria `fynrafinance.expenses`):** po złożeniu wydatku do aktywnych kierowników (`LEADER`) jednostki wydatku i jednostek nad nią, którzy mają FynraFinance i `expenses.approve` obejmujące tę jednostkę (bez autora); po akceptacji albo odrzuceniu do autora (z powodem odrzucenia). Wysyłka po zapisaniu zmiany, z limitem 3 s; błąd Core trafia tylko do logu i nie cofa zmiany. Klucz idempotencji zawiera czas złożenia albo decyzji, więc ponowne złożenie wydatku daje nowy e-mail.

## Uprawnienia, role i kanał zdarzeń

- **Deklaracja:** `packages/contracts/src/permissions.ts` (`definePermissions("fynrafinance", ...)`):
  - `fynrafinance.expenses.submit|read|approve`, `fynrafinance.entries.manage`, `fynrafinance.budgets.read|manage`, `fynrafinance.reports.read`, `fynrafinance.labor_costs.read`, `fynrafinance.settings.manage`.
  - `fynrafinance.settings.manage` i `fynrafinance.labor_costs.read` mają w manifeście `mfa: true` (ADR-0117): Core wymaga drugiego składnika logowania od każdej osoby z rolą, która zawiera któreś z nich, a bez niego kończy sesję przy odświeżeniu tokenu (`mfa_required`).
  - Gotowe role: `fynrafinance.employee` (Pracownik), `fynrafinance.manager` (Kierownik), `fynrafinance.accountant` (Księgowość).
  - Własne wydatki widzi każda osoba z dostępem do produktu, bez ról; nikt nie akceptuje własnego wydatku.
- **Rejestracja w Core:** `pnpm permissions:register` (`apps/web/scripts/register-permissions.mjs` i `src/server/core-registration.ts`, zakres `core:permissions.register`). Wysyła idempotentnie najpierw manifest uprawnień, potem szablony ról.
- **Sprawdzanie po stronie serwera (`src/server/permissions.ts`):**
  - Pamięć podręczna `createPermissionCache` (maks. 5 minut, jedna instancja na proces w `globalThis.__fynrafinancePermissionCache`, odświeżana natychmiast po wzroście `authz_rev`).
  - `assertProductAccess` zwraca `403 PRODUCT_ACCESS_REQUIRED`, gdy `"fynrafinance"` nie ma w `snapshot.products`.
  - `assertPermission` i `assertPermissionScope` sprawdzają dostęp do produktu oraz uprawnienie lub jego efektywny zakres (`ORGANIZATION` albo `LIMITED` z `unitIds` i `resourceIds`).
  - `capabilitiesFromSnapshot` wylicza `Capabilities` dla `GET /api/v1/me`.
  - **Ustawienia tylko w zakresie całej firmy (ADR-0111):** `canOrganizationWide` i `assertOrganizationWidePermission` uznają `fynrafinance.settings.manage` wyłącznie przy zakresie `ORGANIZATION`; przypisanie ograniczone do jednostek nie daje dostępu (Core nie ma takiego ograniczenia, pilnuje go FynraFinance). Lista takich uprawnień: `FYNRAFINANCE_ORGANIZATION_ONLY_PERMISSIONS`.
- **Kanał zdarzeń Core (`src/server/event-feed.ts` i `src/instrumentation.ts`, ADR-0100):**
  - W środowisku Node.js `register()` uruchamia `startCoreEventPolling()`, gdy `FYNRAFINANCE_EVENT_FEED_INTERVAL_MS > 0` (domyślnie `5000`, `0` wyłącza).
  - Po odebraniu `organization.permissions.changed` natychmiast wywołuje `invalidatePermissionCache({ organizationId, accountId })`.
  - Po odebraniu `organization.unit.created`, `.updated` i `.archived` zapomina jednostki i uprawnienia firmy, żeby nową jednostkę dało się od razu wybrać (migawka uprawnień zawiera drzewo jednostek).
  - Po odebraniu `billing.invoice.created` dopisuje fakturę do kolejki, a pętla `startMonoriseInvoiceImports()` robi z niej wydatek (`FYNRAFINANCE_MONORISE_INVOICES_INTERVAL_MS`, domyślnie 15 s; szczegóły w [monorise-invoices.md](monorise-invoices.md)).
  - Po odebraniu `kivotasks.project.changed` i `hirahr.labor_cost.month_published` zapisuje projekty i sumy kosztów pracy ([labor-costs.md](labor-costs.md)).
  - Po odebraniu `organization.data_export.requested` budzi pętlę eksportu (`startDataExports()` / `wakeDataExports()` z `src/server/data-exports.ts`, `FYNRAFINANCE_DATA_EXPORTS_INTERVAL_MS`, domyślnie 5 min; szczegóły w [data-exports.md](data-exports.md)).
  - Po odebraniu `organization.data_deletion.requested` budzi pętlę usuwania danych firmy (`startDataDeletions()` / `wakeDataDeletions()` z `src/server/data-deletions.ts`, `FYNRAFINANCE_DATA_DELETIONS_INTERVAL_MS`, domyślnie 5 min; szczegóły w [data-deletions.md](data-deletions.md)). Odbiorca pomija spóźnione zdarzenia firm z `company_removals` (`skipRemovedCompanies`).
  - Ograniczenie: pamięć podręczna uprawnień działa w pamięci pojedynczego procesu; przed skalowaniem na wiele instancji potrzebna będzie wspólna pamięć podręczna albo kursor na instancję.

## Wspólny limit miejsca na pliki (K-22, ADR-0121, `src/server/storage-limit.ts`)

- Limit firmy zna Core i liczy do niego pliki ze wszystkich aplikacji (domyślnie 10 GB). FynraFinance zgłasza sumę dokumentów wydatków i przychodów (`reportProductUsage`, osobny token z samym `core:usage.report`), a w odpowiedzi dostaje przydział: limit firmy minus pliki innych aplikacji.
- `checkStorage` sprawdza miejsce przed zapisem pliku w S3, a `claimStorage` ostatecznie w transakcji zapisującej dokument, pod blokadą doradczą na firmę. Brak miejsca daje `409 STORAGE_QUOTA_EXCEEDED`, a plik w S3 jest usuwany.
- Przydział jest pamiętany najwyżej minutę, a raport idzie najwyżej raz na minutę na firmę po dodaniu i usunięciu dokumentu, szkicu wydatku albo przychodu (`createStorageLimit` z `@monorise-team/sdk`). Gdy Core nie odpowiada w 3 s, dokument jest przyjmowany, a raport idzie później.
- `startStorageUsageJob()` (`src/server/storage-usage-job.ts`, `FYNRAFINANCE_STORAGE_USAGE_INTERVAL_MS`, domyślnie co 24 h, pierwszy raz minutę po starcie, `0` wyłącza) przelicza firmy z tabeli `document_organizations`.

## Model danych wydatków (etap 1a, `packages/db`)

- **Tabele z RLS po `organization_id`** (migracja `20261210090000_expenses`):
  - `expense_categories`: kategorie firmy; nazwa unikalna bez względu na wielkość liter, kategorii z wydatkami się nie usuwa, tylko wyłącza. `ensureDefaultExpenseCategories(tx, organizationId)` dodaje gotową listę (`DEFAULT_EXPENSE_CATEGORIES`), gdy firma nie ma żadnej.
  - `expenses`: autor (`account_id`, opcjonalnie `employee_id`), jednostka Core (`unit_id`), kategoria, kontrahent (nazwa, NIP wielkimi literami bez spacji), numer i data dokumentu, waluta, kurs (`NBP` z numerem tabeli albo `MANUAL`) i stan `DRAFT` → `SUBMITTED` → `APPROVED` albo `REJECTED` → `SETTLED`.
  - `expense_lines`: kwoty w najmniejszej jednostce waluty (`BIGINT`, poniżej 10^14, serwer zamienia na `number`), stawka VAT (`RATE_23`, `RATE_8`, `RATE_5`, `RATE_0`, `EXEMPT`, `NOT_SUBJECT`, `REVERSE_CHARGE`) i kwoty w złotych, puste do czasu poznania kursu.
  - `expense_documents`: zdjęcie albo PDF do 25 MB; klucz obiektu `expenses/<firma>/<wydatek>/<dokument>`.
  - `expense_events`: historia (tylko dopisywanie, zawsze w imieniu zalogowanej osoby).
- **Bez RLS:** `exchange_rates`, pamięć średnich kursów NBP (dane publiczne).
- **Baza pilnuje sama:**
  - Złożony wydatek ma jednostkę, kategorię, kontrahenta i datę dokumentu.
  - Każdy stan ma dokładnie swoje znaczniki: kto i kiedy złożył, zdecydował albo rozliczył, a odrzucenie ma powód.
  - Nikt nie akceptuje własnego wydatku; rozliczenie waluty obcej wymaga kursu.
  - Brutto = netto + VAT; stawki bez VAT mają VAT równy zero.
  - Wydatek tworzy tylko jego autor, a usunąć można tylko własny szkic (polityki `own_expense_insert` i `own_draft_delete`). Kto może akceptować i rozliczać, sprawdza serwer z migawki uprawnień Core.

- **Faktury za Monorise** (migracja `20261225200000_monorise_invoices`): wydatek ma `source` (`PERSON` albo `MONORISE`), `ksef_number`, `monorise_invoice_id`, `correction` i `corrected_invoice_ids`. Faktura za Monorise nie ma autora, dodaje ją tylko serwer, a danych z niej nie da się zmienić. Kwoty ujemne są możliwe tylko w jej korekcie. `organization_settings` trzyma ustawienia firmy, a `monorise_invoice_imports` (bez RLS) kolejkę faktur do pobrania.

- **Koszty pracy i projekty** (migracja `20261225230000_labor_costs`): `kivotasks_projects`, `labor_cost_months` i `labor_cost_parts` zapisuje tylko odbiorca zdarzeń, a wydatek i przychód mają opcjonalny `project_id`. Kategoria wydatków ma `labor_cost`. Szczegóły w [labor-costs.md](labor-costs.md).

## Model danych przychodów, budżetów i skrzynki (etap 2a, `packages/db`)

- **Tabele z RLS po `organization_id`** (migracja `20261210120000_incomes_budgets`):
  - `income_categories`: kategorie przychodów, osobne od kategorii kosztów; `ensureDefaultIncomeCategories(tx, organizationId)` dodaje gotową listę (`DEFAULT_INCOME_CATEGORIES`).
  - `incomes`, `income_lines`, `income_documents`: przychód bez akceptacji (jednostka, kategoria, klient i NIP, numer i data dokumentu, waluta i kurs jak w wydatkach), kto dodał i kto ostatnio zmienił; klucz dokumentu `incomes/<firma>/<przychód>/<dokument>`.
  - `budgets`: budżet jednostki Core na miesiąc, kwartał albo rok (`MONTH`, `QUARTER`, `YEAR` od pierwszego dnia okresu), w groszach netto w złotych; kategoria kosztów opcjonalna (bez niej cała jednostka). Wykonanie liczy serwer z wydatków.
  - `budget_alerts`: ostrzeżenie przy 80% albo 100% z wykonaniem i kwotą budżetu z chwili przekroczenia; wygaszone (`cleared_at`) zostaje w historii.
  - `inbox_items`: skrzynka FynraFinance; na razie wpisy `BUDGET_THRESHOLD` wskazujące ostrzeżenie.
- **Baza pilnuje sama:**
  - Jeden budżet na jednostkę, kategorię i okres (`NULLS NOT DISTINCT`, więc także jeden bez kategorii); okres zaczyna się pierwszego dnia miesiąca, kwartału albo roku.
  - Jedno aktywne ostrzeżenie na budżet i próg, zapisane tylko po osiągnięciu progu.
  - Przychód i budżet dodaje oraz zmienia zalogowana osoba w swoim imieniu (polityki `own_income_*` i `own_budget_*`); kategorii kosztów użytej w budżecie nie da się usunąć.
  - Wpisy skrzynki dla innych osób serwer dodaje przez `createMany` (bez `RETURNING`), ale czytać i oznaczać je może tylko adresat (`own_inbox_select`, `own_inbox_update`); zmienić można tylko `read_at` i `archived_at`.
  - Kto może ustawiać budżety i wpisywać przychody, sprawdza serwer z migawki uprawnień Core (etapy 2b i 2c).

## Przychody, budżety i skrzynka (etapy 2b i 2c, `apps/web/src/server`)

- **Przychody (`incomes-service.ts`):** Prisma przez `withUser`, bez akceptacji. Wpisuje `entries.manage` obejmujące jednostkę (przy zmianie jednostki także nową), czyta suma zakresów `reports.read` i `entries.manage`; przychód spoza zasięgu daje `404`. Kurs NBP jak w wydatkach przy dodaniu i przy zmianie waluty albo daty dokumentu (przy awarii NBP `needsExchangeRate`), ręczny kurs `PUT …/exchange-rate`. Zmiany idą z blokadą optymistyczną po `updatedAt` (`409 CONFLICT`). Dokumenty jak w wydatkach (`document-upload.ts`: wspólne czytanie `multipart`, bajty magiczne i pobieranie). Usunięcie zapisuje wpis w dzienniku Core.
- **Okresy i wykonanie (`budget-periods.ts`, `budget-usage.ts`):** okres z pierwszego dnia miesiąca, kwartału albo roku; etykiety „grudzień 2026”, „I kwartał 2026”, „rok 2026”. `computeBudgetUsage` jednym zapytaniem SQL sumuje netto PLN pozycji wydatków `SUBMITTED`, `APPROVED` i `SETTLED` według jednostki, kategorii, miesiąca daty dokumentu i stanu, a potem składa budżety: poddrzewo jednostki, kategoria albo wszystkie. Wykonanie to `APPROVED` + `SETTLED`; `SUBMITTED` idzie osobno (`pendingAmount`); wydatki bez kursu liczy `missingRateCount`. Procent zaokrąglony w dół na liczbach całkowitych.
- **Budżety (`budgets-service.ts`):** czyta suma `budgets.read` i `budgets.manage`, ustawia, zmienia i usuwa `budgets.manage` obejmujące jednostkę. `wholeYear` tworzy w jednej transakcji budżety na każdy miesiąc albo kwartał roku (konflikt któregokolwiek daje `409`). Karta budżetu pokazuje do 500 wydatków okresu. `GET /expenses/{id}/budget-impact` zwraca budżety jednostki wydatku i jednostek nad nią z tą samą kategorią albo bez kategorii i wykonanie po akceptacji.
- **Ostrzeżenia (`budget-alerts.ts`, kategoria e-maili `fynrafinance.budgets`):** `evaluateBudgetAlerts` po akceptacji wydatku, po zmianie kursu zaakceptowanego wydatku i po ustawieniu albo zmianie kwoty budżetu. Osiągnięty próg 80% albo 100% bez aktywnego ostrzeżenia zapisuje ostrzeżenie; próg, którego wykonanie już nie osiąga (np. po podniesieniu kwoty), zostaje wygaszony i może zadziałać ponownie. Na budżet idzie jedno powiadomienie z najwyższym nowym progiem: wpis w skrzynce i e-mail przez Core (klucz `fynrafinance:budget-alert:<ostrzeżenie>:<konto>`, link `#budzety`). Adresaci: aktywni kierownicy jednostki budżetu z dostępem do budżetu tej jednostki (a gdy ich nie ma, najbliższej jednostki wyżej) oraz autor budżetu. Działa po zapisaniu zmiany i nigdy nie cofa jej przy błędzie.
- **Skrzynka (`inbox-service.ts`):** tylko własne wpisy (RLS), tytuł i treść składa serwer; `GET /inbox/summary` liczy nieprzeczytane do dzwonka. Usunięcie budżetu usuwa jego ostrzeżenia i wpisy skrzynek (kaskada w bazie).

## Powłoka aplikacji (`apps/web/src/app/app/`)

- Korzysta wyłącznie z `@monorise-team/ui` i tokenów `@monorise-team/tokens` (ADR-0091).
- `FynraFinanceApp.tsx`: zarządza stanem sesji (`LoadingView`, `SignedOutView` z bezpiecznym powrotem `sanitizeReturnTo`, `LoadErrorView`, `NoAccessView`) i wyborem widoku z fragmentu URL (`app-views.ts`: `#skrzynka`, `#moje-wydatki`, `#wydatki`, `#przychody`, `#budzety`, `#raporty`, `#ustawienia`, `#ustawienia/wyglad`, `#ustawienia/kategorie`, `#ustawienia/faktury`; stary `#wyglad` otwiera sekcję Wygląd). Do aplikacji wystarcza dostęp do produktu (własne wydatki). Po zalogowaniu `SignedInApp` wczytuje jednostki oraz kategorie wydatków i przychodów, liczy nieprzeczytane wpisy skrzynki (`GET /inbox/summary` na starcie, co 60 s, po powrocie do karty i po każdej zmianie danych) i trzyma stan kart oraz formularzy wydatku, przychodu i budżetu oraz okna eksportu, bo otwiera je też paleta poleceń.
- `FynraFinanceShell.tsx`: `AppShell`, zwijany `SidebarShell` (na górze przełącznik aplikacji `AppSwitcher` korzystający z `app-links.ts` i pola `apps` z `/api/v1/me`, ADR-0118; Skrzynka z licznikiem nieprzeczytanych poniżej; w stopce jedno wejście „Ustawienia” dla wszystkich nad „Przełącz konto”), paleta poleceń `⌘K` (`CommandPalette`), pomoc skrótów (`ShortcutsHelp` pod `?`) i skróty `g n` (Skrzynka), `g m` (Moje wydatki), `g e` (Wydatki), `g a` (Wydatki do akceptacji), `g p` (Przychody), `g b` (Budżety), `g r` (Raporty), `g o` (Ustawienia), `g w` (Wygląd) oraz `n` (Dodaj wydatek). Pozycje menu, palety i skróty zależą od `capabilities`: „Wydatki” widzi osoba z `expenses.read`, `expenses.approve` albo `entries.manage`, „Przychody” osoba z `reports.read` albo `entries.manage` (dodaje tylko `entries.manage`), „Budżety” osoba z `budgets.read` albo `budgets.manage` (ustawia tylko `budgets.manage`), „Raporty” osoba z `reports.read` albo `entries.manage` (sumy tylko `reports.read`, eksport tylko `entries.manage`, także w palecie jako „Eksport dla biura rachunkowego” i przyciskiem w „Wydatki”), „Ustawienia” widzi każda osoba (sekcję „Kategorie” tylko z `settings.manage`).
- `components/ExpenseViews.tsx`: „Moje wydatki” (własne, filtr stanu) i „Wydatki” (`scope=all`, filtry stanu, jednostki z poddrzewem, kategorii i miesiąca dokumentu; osoba z `expenses.approve` zaczyna od „Do akceptacji”). Listy (`ExpenseList.tsx`, `use-load.ts`) doczytują kolejne strony kursorem (`useCursorPages`, wspólne z przychodami).
- `components/ExpenseEditorDialog.tsx`: formularz nowego wydatku i szkicu (także odrzuconego, który po zapisie wraca do szkicu). Kwoty i VAT są we wspólnym `AmountFields.tsx` (VAT liczy się sam z netto i stawki przez `computeVatMinor` w `expense-ui.ts`, zaokrąglenie jak na serwerze, a po ręcznej poprawie zostaje wpisana kwota), plik w `DocumentField.tsx`. Zapis tworzy albo poprawia szkic, usuwa zaznaczone dokumenty, wysyła nowy plik i opcjonalnie składa wydatek; po błędzie kolejny zapis poprawia ten sam szkic.
- `components/ExpenseDetailDialog.tsx`: karta wydatku z kwotami (i przeliczeniem na złote), kursem, podglądem zdjęć dokumentów, historią i przyciskami według flag `can…` z API: poprawa, złożenie, wycofanie, usunięcie szkicu, akceptacja, odrzucenie z wymaganym powodem, ręczny kurs i rozliczenie. Dla wydatku złożonego, zaakceptowanego albo rozliczonego pokazuje „Wpływ na budżety” (`BudgetImpactSection.tsx`, `GET /expenses/{id}/budget-impact`): wykonanie, stan po akceptacji i plakietkę przy 80% i 100%. Wspólne części kart (`Field`, dokumenty, kurs i okno ręcznego kursu) są w `detail-parts.tsx`.
- `components/InvoicesToCompleteBanner.tsx` i `InvoiceCompletionDialog.tsx`: faktury za Monorise, które czekają na jednostkę i kategorię ([monorise-invoices.md](monorise-invoices.md)).
- `components/IncomesView.tsx`, `IncomeEditorDialog.tsx`, `IncomeDetailDialog.tsx`: „Przychody” z filtrami jednostki, kategorii i miesiąca dokumentu, formularz (klient, NIP, numer dokumentu, data, jednostka, kategoria, kwoty, opis, plik) i karta z kursem, dokumentami, poprawą i usunięciem.
- `components/BudgetsView.tsx`, `BudgetEditorDialog.tsx`, `BudgetDetailDialog.tsx`, `BudgetMeter.tsx`: „Budżety” z filtrami roku, okresu i jednostki, pogrupowane według drzewa jednostek, z paskiem wykonania (żółty od 80%, czerwony od 100%, jaśniejsza część to wydatki w akceptacji) i licznikiem przekroczonych. Formularz ustawia budżet jednostki (z kategorią albo na wszystkie wydatki) na miesiąc, kwartał albo rok, także od razu na każdy okres roku (`wholeYear`); przy zmianie zmienia się tylko kwota i notatka. Karta pokazuje plan, wykonanie, kwotę w akceptacji, resztę albo przekroczenie i wydatki okresu (klik otwiera kartę wydatku). Okresy i progi liczy `budget-ui.ts`.
- `components/ReportsView.tsx`: „Raporty” z wyborem roku, okresu (miesiąc, kwartał, rok), miesiąca albo kwartału i jednostki; trzy sumy (przychody, koszty, wynik w kolorze) z kwotą w akceptacji i ostrzeżeniem o pozycjach bez kursu, tabela jednostek w drzewie (kwoty z zespołami), paski kategorii kosztów i przychodów z udziałem w procentach i wykres miesięcy (przychody i koszty, wynik). „Pobierz CSV” to link do `GET /reports/summary.csv` (sesja w ciasteczku). Pomocnicze funkcje (miesiące, udziały, odmiana „pozycji”) są w `report-ui.ts`.
- `components/LaborCostsReport.tsx`: „Koszty pracy” i „Rentowność projektów” w „Raportach” dla osoby z `readLaborCosts` ([labor-costs.md](labor-costs.md)). Wspólne części tabel i kafelków są w `report-parts.tsx`.
- `components/AccountingExportDialog.tsx`: okno „Eksport dla biura rachunkowego” (miesiąc, domyślnie poprzedni, jednostka, „Tylko rozliczone wydatki”); pobiera ZIP przez `fetch`, zapisuje go jako `fynrafinance-RRRR-MM.zip`, a błąd API (np. za duży miesiąc) pokazuje w oknie. Karty wydatku i przychodu pokazują termin przechowywania dokumentów (`retainUntil` w `DocumentsSection`), a potwierdzenie usunięcia przychodu przypomina o nim.
- `components/InboxView.tsx`: „Skrzynka” z ostrzeżeniami budżetów (bieżące i archiwum); klik oznacza wpis jako przeczytany i otwiera kartę budżetu, przyciski przełączają przeczytanie i archiwum, „Oznacz wszystkie jako przeczytane” czyści licznik.
- `components/SettingsView.tsx` i `components/CategoriesSettings.tsx`: wspólny ekran „Ustawienia” (`SettingsLayout` z `surface="none"`): sekcja „Wygląd” (`AppearanceControls`, dla wszystkich) i sekcja „Kategorie” (`CategoriesSection` dla wydatków i przychodów: dodanie, zmiana nazwy, wyłączenie, usunięcie nieużywanej) i „Faktury za Monorise” (`InvoicesSettings.tsx`, przełącznik); obie sekcje firmy tylko z `settings.manage`.

## Polecenia robocze

```bash
pnpm install && pnpm setup:env && pnpm db:up && pnpm db:migrate
pnpm storage:up           # lokalny MinIO na portach 9040 i 9041 oraz zasobniki dokumentów
pnpm permissions:register # rejestracja uprawnień i gotowych ról w MonoriseCore
pnpm openapi              # generowanie openapi/fynrafinance-api.json
pnpm openapi:check        # weryfikacja aktualności openapi/fynrafinance-api.json
pnpm dev                  # fynra.localhost:3700 i fynrafinance.localhost:3700
pnpm check                # pełne kontrole (wymaga lokalnego PostgreSQL)
pnpm test                 # testy we wszystkich paczkach
pnpm shared:update        # aktualizacja paczek @monorise-team/* do jednej wersji
```
