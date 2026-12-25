# Usunięcie danych firmy (K-26, ADR-0120)

Przykład: umowa Acme skończyła się 1 marca, a Anna pobrała eksport. 31 marca Core zleca usunięcie. FynraFinance usuwa wszystkie pliki, wydatki, przychody, budżety, ostrzeżenia, ustawienia firmy, czekające faktury za Monorise, sumy kosztów pracy, projekty z KivoTasks, wpisy skrzynki, sesje i zlecenia usunięcia danych osób z Acme i potwierdza to w Core. Dopiero wtedy Core usuwa firmę u siebie.

## Przebieg

1. Core wysyła `organization.data_deletion.requested`. `event-feed.ts` tylko budzi pętlę.
2. `startDataDeletions` (`createDataDeletions` z `@monorise-team/sdk`) odbiera zlecenie z Core (klient `getDataRequestsCoreClient()` z osobnym tokenem `core:data_requests.write`). Bez zdarzenia pyta co `FYNRAFINANCE_DATA_DELETIONS_INTERVAL_MS` (domyślnie 5 minut, `0` wyłącza).
3. `deleteCompanyData` wpisuje firmę do `company_removals`, usuwa oba prefiksy plików w magazynie S3 (`expenses/<firma>/` i `incomes/<firma>/`, najwyżej 10 obiektów naraz, także osierocone pliki bez wiersza w bazie), a potem usuwa wiersze firmy tabela po tabeli (najpierw wiersze zależne), każdą w osobnej transakcji.
4. Zadania w tle mogą jeszcze coś dopisać podczas usuwania, więc przebieg po wszystkich tabelach powtarza się aż jeden cały przebieg nie usunie żadnego wiersza (maksymalnie 5 przebiegów; po piątym niepustym przebiegu rzuca błąd bez danych firmy).
5. Pętla potwierdza zlecenie w Core. Po błędzie wraca ono po 30 minutach, a następna próba usuwa resztę. W logu jest tylko numer zlecenia i typ błędu, bez danych firmy, nazw plików ani kluczy magazynu.

## Co znika, a co zostaje

Znika wszystko z danymi firmy, także dokumenty księgowe zatrzymane po usunięciu danych osoby. Obowiązek przechowywania ma firma, a dostała je w eksporcie.

| Zostaje              | Powód                                                |
| -------------------- | ---------------------------------------------------- |
| `company_removals`   | znacznik (identyfikator firmy, numer zlecenia, data) |
| `event_feed_cursors` | miejsce w kanale zdarzeń wspólne dla wszystkich firm |
| `processed_events`   | losowe identyfikatory zdarzeń, bez firmy i osoby     |
| `exchange_rates`     | publiczne kursy NBP, wspólne dla wszystkich firm     |

## Zasady

- Dane firmy usuwa tylko transakcja `withCompanyRemoval` z `@fynrafinance/db`. RLS pozwala w niej czytać i usuwać wiersze jednej firmy oznaczonej w `company_removals`. Niczego nie da się w niej dodać ani zmienić (`company_removal_guard_*`).
- Odbiorca zdarzeń pomija firmy z `company_removals` (`skipRemovedCompanies`), więc spóźnione zdarzenie niczego nie odtworzy. Blokada firmy sprawia, że usuwanie czeka na trwający zapis zdarzenia.
- Poza trybem usuwania firmy dotychczasowe reguły pozostają bez zmian: polityki `own_draft_delete`, `own_inbox_select` i `person_removal_inbox_delete` zachowują swoje warunki, a `expense_events` i `budget_alerts` nadal pozwalają usuwać wyłącznie w trybie usuwania firmy (`company_removal_only_delete`). Tabela `person_removals` nie ma RLS, więc chroni ją wyzwalacz `person_removals_delete_guard`.
- Prefiksy plików w S3 budują pomocniki `expenseDocumentsPrefix`, `incomeDocumentsPrefix` i `companyDocumentStoragePrefixes` z `apps/web/src/server/document-helpers.ts`. Budowanie kluczy dokumentów korzysta z tych samych pomocników.
- Nowa tabela z danymi firmy: dopisz ją do `DELETE_BY_MODEL` (najpierw wiersze zależne) i dodaj w migracji polityki `company_removal_select`, `company_removal_delete` oraz `company_removal_guard_*`. Każda polityka zezwalająca zaczyna się od `organization_id = current_organization_id()`, bo inaczej baza przestaje używać indeksów firmy (pilnuje tego `packages/db/test/rls-indexes.test.ts`). Tabelę bez danych firmy dopisz do `KEPT_MODELS` z powodem.

Testy: `apps/web/test/data-deletions-db.test.ts` (PostgreSQL i atrapa Core) oraz `apps/web/test/data-deletions.test.ts` (testy jednostkowe bez bazy).
