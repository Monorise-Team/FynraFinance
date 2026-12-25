# FynraFinance

Finanse firmy Monorise w przeglądarce: wydatki z dokumentami i akceptacją, przychody, budżety oddziałów i zespołów oraz raporty według jednostek. Zakresem funkcji wzorujemy się na Pleo i Spendesk dopasowanych do polskich realiów ([ADR-0111](https://github.com/Monorise-Team/MonoriseDocumentation/blob/main/adr/ADR-0111-fynrafinance-expenses-budgets.md)). Logowanie, firmy, pracownicy, jednostki i uprawnienia pochodzą z MonoriseCore.

## Etapy

| Etap | Zakres                                                                                                 | Stan   |
| ---- | ------------------------------------------------------------------------------------------------------ | ------ |
| 0    | szkielet: logowanie przez Core, `/me`, uprawnienia i role, kanał zdarzeń, powłoka aplikacji, strona    | gotowy |
| 1    | wydatki: kategorie, dokumenty, kwoty netto/VAT/brutto w groszach, kurs NBP, akceptacja, rozliczenie    | gotowy |
| 2    | przychody i budżety: budżety jednostek według kategorii, plan a wykonanie, ostrzeżenia przy 80% i 100% | gotowy |
| 3    | raporty i eksport: zestawienia według jednostek, wynik jednostki, eksport CSV dla biura rachunkowego   | gotowy |

## Części

| Katalog              | Co to jest                                                                                               |
| -------------------- | -------------------------------------------------------------------------------------------------------- |
| `apps/web`           | Next.js na porcie 3700: `fynra.localhost` (strona i API `/api/v1`), `fynrafinance.localhost` (aplikacja) |
| `packages/contracts` | schematy Zod, typy API, manifest uprawnień `fynrafinance.*` i gotowe role                                |
| `packages/db`        | Prisma 7 z RLS, lokalnie PostgreSQL w Dockerze na porcie 5438                                            |
| `packages/client`    | typowany klient API dla przeglądarki                                                                     |

Szczegóły dla agentów: [architektura](docs/agents/architecture.md), [API](docs/agents/api.md), [baza](docs/agents/database.md), [faktury za Monorise](docs/agents/monorise-invoices.md), [koszty pracy i projekty](docs/agents/labor-costs.md), [usuwanie danych osoby](docs/agents/person-removals.md), [eksport danych firmy](docs/agents/data-exports.md), [usuwanie danych firmy](docs/agents/data-deletions.md), [tryb wsparcia](docs/agents/support-mode.md).

## Uruchomienie lokalnie

Wymaga działającego MonoriseCore (`Repos/MonoriseCore`, porty 3100 i 3200) z klientem `fynrafinance-web` z `pnpm oauth:seed`.

```bash
pnpm install
pnpm setup:env      # apps/web/.env.local i packages/db/.env
pnpm db:up          # PostgreSQL fynra-finance-database na porcie 5438
pnpm db:migrate     # migracje w bazie roboczej i testowej
pnpm storage:up     # MinIO fynra-finance-file-storage na porcie 9040 i zasobniki dokumentów
pnpm permissions:register
pnpm dev            # http://fynrafinance.localhost:3700
```

Firma potrzebuje dostępu do produktu (`pnpm entitlement:grant -- --organization <domena> --product fynrafinance` w MonoriseCore), a osoba dostępu do aplikacji w Portalu.

Trasa `GET /api/v1/me` przekazuje pole `apps` z MonoriseCore (`products` i `portal`). Gdy osoba ma dostęp do co najmniej dwóch aplikacji w firmie, na górze paska bocznego pojawia się przełącznik aplikacji (ADR-0118). Każdy link prowadzi przez `/api/auth/sign-in` docelowej aplikacji z parametrem `login_hint`, dzięki czemu przy kilku kontach w przeglądarce osoba zostaje na tym samym koncie. W środowiskach podglądu przełącznik pozostaje ukryty, ponieważ nie mają jeszcze stałych adresów (ADR-0097).

Faktury za abonament Monorise same stają się wydatkami, z kwotami, numerem KSeF i plikiem PDF (K-20, ADR-0127). Przy pierwszej księgowa Ewa wybiera jednostkę i kategorię, a następne od razu trafiają do akceptacji. Wyłącza się to w „Ustawieniach”. Szczegóły: [`docs/agents/monorise-invoices.md`](docs/agents/monorise-invoices.md).

Gdy firma ma też HiraHR albo KivoTasks, „Raporty” pokazują koszty pracy i rentowność projektów (K-19, ADR-0128). Projekt „Nowy magazyn” ma np. 30 000 zł przychodów, 11 400 zł wydatków i 7 900 zł kosztu pracy, czyli wynik 10 700 zł. HiraHR przekazuje tylko sumy co najmniej trzech osób, a widzi je księgowość. Szczegóły: [`docs/agents/labor-costs.md`](docs/agents/labor-costs.md).

Gdy firma usunie w Core dane osoby (K-26, ADR-0120), FynraFinance od razu usuwa jej szkice, odrzucone wydatki z plikami (przez kolejkę `person_removal_files`), wpisy skrzynki i sesje, a złożone, zaakceptowane i rozliczone wydatki trzyma tak długo jak inne dokumenty księgowe, czyli do 31 grudnia szóstego roku po roku dokumentu (potem usuwa dokumenty i opisy, zostawiając kwoty do raportów). Szczegóły: [`docs/agents/person-removals.md`](docs/agents/person-removals.md).

Na zlecenie Core FynraFinance pakuje dane firmy do [eksportu](docs/agents/data-exports.md), a 30 dni po końcu umowy [usuwa wszystkie jej dane](docs/agents/data-deletions.md) i to potwierdza.

Gdy Owner zgodzi się na dostęp serwisowy (K-24, ADR-0119), operator Monorise ogląda wydatki, przychody, budżety i raporty firmy w [trybie wsparcia](docs/agents/support-mode.md). Niczego nie zmienia, nie widzi szkiców i nie otwiera plików ani eksportów, a każdy obejrzany widok trafia do dziennika firmy.

`pnpm check` uruchamia formatowanie, zgodność wersji, OpenAPI, lint, typy, testy (z lokalną bazą) i budowę.

## Kontener dla serwerów

Aplikacja działa na serwerach jako obraz kontenera (ADR-0125). Workflow `Containers` buduje go wspólnym przepisem z [Monorise-Team/.github](https://github.com/Monorise-Team/.github/tree/main/containers) i uruchamia z pustą bazą oraz atrapą Core. Ustawienia próby są w `apps/web/container.json`.

- Obraz nie zawiera adresów ani sekretów: serwer bierze je ze zmiennych środowiskowych. Nazwę, pod którą działa aplikacja, poznaje z `FYNRAFINANCE_APP_URL`.
- Wymagane ustawienia wymienia `apps/web/src/server/required-settings.ts`. Gdy na serwerze któregoś brakuje, `/api/v1/health` zwraca błąd, a jego nazwa jest w logach. Nowe wymagane ustawienie dopisz tam i do `container.json`.
- Obraz `tools` służy do migracji (`pnpm --filter "./packages/db" run migrate:deploy`) i rejestracji uprawnień (`pnpm --filter "./apps/web" run permissions:register`).
- Na serwery testowe kod wchodzi tylko z gałęzi `preview` (ADR-0097): przy pull requeście wydania albo po `gh workflow run deploy-preview.yml`. Kroki opisuje [README organizacji](https://github.com/Monorise-Team/.github#wdrożenia-na-serwery-testowe).
