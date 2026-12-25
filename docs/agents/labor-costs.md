# Koszty pracy i rentowność projektów (K-19, ADR-0128)

Przykład: w październiku projekt „Nowy magazyn” ma 30 000 zł przychodów, 11 400 zł wydatków i 7 900 zł kosztu pracy. Księgowa Ewa widzi w „Raportach” wynik 10 700 zł. Pensji pracownicy Anny nie zobaczy nikt w FynraFinance, bo HiraHR przekazuje tylko sumy co najmniej trzech osób.

## Skąd są dane

`event-feed.ts` odbiera z kanału Core dwa zdarzenia produktów i zapisuje je w `labor-cost-events.ts`:

- `kivotasks.project.changed`: nazwa, stan i archiwizacja projektu (`kivotasks_projects`). Starsza wersja projektu nie nadpisuje nowszej.
- `hirahr.labor_cost.month_published`: sumy miesiąca na jednostki i projekty. Duża firma dostaje miesiąc w częściach (`labor_cost_parts`). Dopiero komplet jednej wersji zastępuje poprzednie sumy w `labor_cost_months`, więc raport nie pokazuje połowy miesiąca.

FynraFinance niczego nie dolicza do sum z HiraHR i nie pyta HiraHR o szczegóły. Zdarzenie z niezgodnym zasobem jest pomijane z ostrzeżeniem w logu, bez kwot. Jak powstają sumy, opisuje `docs/agents/labor-costs.md` w HiraHR.

## Kto co widzi

- **Koszty pracy i rentowność projektów** (`GET /reports/labor-costs`): osoba, która ma `fynrafinance.labor_costs.read` i `fynrafinance.reports.read`, oba w zakresie całej firmy (`canReadLaborCosts`, w `capabilities` pole `readLaborCosts`). Uprawnienie ma `mfa: true` i jest w roli „Księgowość”. Kierownik go nie dostaje.
- **Reszta osób z raportami** widzi je jak dotąd, z dopiskiem „bez kosztów pracy”, gdy firma ma sumy za ten okres (`laborCostsExcluded`).
- **Lista projektów** (`GET /projects`): osoba z `entries.manage`. Lista ma nazwy wszystkich projektów firmy, także tych, do których osoba nie ma dostępu w KivoTasks.
- **Projekt przy wydatku i przychodzie**: osoba z `entries.manage` w jednostce dokumentu albo z dostępem do kosztów pracy. Pozostałe osoby, także autor wydatku, dostają `project: null`.
- **Operator w trybie wsparcia** nie widzi niczego z tej strony: tras nie ma w `SUPPORT_ROUTES`.

## Projekt przy dokumencie

- Przychód: pole `projectId` w `POST` i `PATCH /incomes`.
- Wydatek: `PUT /expenses/{id}/project`, od złożenia (`SUBMITTED`, `APPROVED`, `SETTLED`), także przy fakturze za Monorise. Szkicu nie da się przypisać, bo prowadzi go autor.
- Wybrać można tylko projekt, którego nie zarchiwizowano w KivoTasks. Wybrany wcześniej zostaje przy dokumencie po archiwizacji.
- Zmiana projektu nie zapisuje się w historii wydatku, bo historię widzi autor. Eksport dla biura rachunkowego nie ma projektu.

## Jak liczy raport

- Przychody i wydatki są netto w złotych, według daty dokumentu, jak w `GET /reports/summary`. Wydatki tylko zaakceptowane i rozliczone.
- `resultAmount` to przychody minus wydatki minus koszt pracy. Gdy nie ma osobnej sumy, `laborCostAmount` jest `null`, a wynik jest bez kosztu pracy.
- **Bez liczenia dwa razy:** kategoria wydatków może mieć oznaczenie `laborCost` („Lista płac”). Jej wydatki raport pomija w miesiącach, za które są sumy z HiraHR (`skippedCostAmount`). W pozostałych miesiącach liczy je zwyczajnie.
- **Jednostki** obejmują podległe zespoły. `includesSmaller` („w tym mniejsze zespoły”) oznacza, że HiraHR połączył zespoły mniejsze niż trzy osoby.
- **Projekty** są tylko w raporcie całej firmy, bo HiraHR nie dzieli kosztu projektu na jednostki. Z wybraną jednostką i w firmie bez projektów z KivoTasks `projects` jest `null`. Wiersze „Inne projekty” i „Poza projektami” mają tylko koszt pracy.
- `received` przy miesiącu mówi, ile osób jest w sumie i ilu brakuje danych („Bez 2 osób, brakuje danych”), zawsze dla całej firmy.
- Firma bez HiraHR widzi rentowność z samych przychodów i wydatków.

## Ekran

- `LaborCostsReport.tsx` w „Raportach”: „Koszty pracy” (sumy, miesiące, jednostki) i „Rentowność projektów”, z tym samym okresem i jednostką co raport wyżej.
- `ProjectSelect.tsx`: wybór projektu w formularzu przychodu i na karcie wydatku. Gdy firma nie ma projektów, pola nie ma.
- `CategoriesSettings.tsx`: „Oznacz kategorię jako koszty pracy” pod listą kategorii wydatków.

## Eksport i usuwanie danych

Tabele nie mają danych osób, więc usunięcie danych osoby ich nie dotyczy, a sumy zostają. `kivotasks_projects` i `labor_cost_months` są w [eksporcie](data-exports.md) i w [usuwaniu danych firmy](data-deletions.md), a `labor_cost_parts` tylko w usuwaniu.

## Próba lokalna

Core, HiraHR i FynraFinance muszą działać, a firma mieć obie aplikacje. W HiraHR otwórz „Koszty pracy”, wybierz miesiąc i kliknij „Przekaż do FynraFinance”. Sumy pojawiają się w raporcie po kilkunastu sekundach. Projekty przychodzą z KivoTasks po ich zmianie.

Testy: `apps/web/test/labor-costs.test.ts` (PostgreSQL i atrapa Core) i `apps/web/test/report-ui.test.ts` (teksty raportu).
