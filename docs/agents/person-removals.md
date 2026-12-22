# Usunięcie danych osoby (K-26, ADR-0120)

Przykład: Acme usuwa w Core dane Jana, który miał szkic, odrzucony wydatek i rozliczoną fakturę z 27 listopada 2026. FynraFinance od razu usuwa szkic i odrzucony wydatek (razem ze zdjęciami przez kolejkę), wpisy skrzynki i sesje. Fakturę trzyma do 31.12.2032, a potem usuwa jej zdjęcie, opis i numer dokumentu. Kwoty zostają, żeby raporty firmy się zgadzały.

## Przebieg

1. `event-feed.ts` odbiera `organization.employee.anonymized` i w tej samej transakcji woła `removePersonInTx` (`apps/web/src/server/person-removals.ts`), a potem czyści pamięć katalogu firmy i uprawnień konta.
2. Zlecenie trafia do `person_removals`: numer z Core, firma, pracownik, opcjonalne dawne konto, termin przechowywania i data potwierdzenia. Tabela nie ma RLS, bo trzyma tylko identyfikatory i daty, a pętla w tle czyta zlecenia wszystkich firm. Gdy `accountId` jest puste, osoba nie miała danych w FynraFinance, więc zlecenie zostaje bez terminu.
3. Magazyn plików S3 nie należy do transakcji bazy, więc przed usunięciem wierszy dokumentów ich `storage_key` trafia do `person_removal_files` (tylko identyfikatory, bez RLS).
4. `startPersonRemovals` (`createPersonRemovals` z `@monorise-team/sdk`, `FYNRAFINANCE_PERSON_REMOVALS_INTERVAL_MS`, domyślnie 15 s) przed wysłaniem potwierdzeń woła `deleteRemovedFiles()`: usuwa pliki z S3 porcjami, kasuje wiersz kolejki dopiero po usunięciu obiektu i zgłasza zmianę zużycia miejsca przez `reportStorageChange` raz na firmę. Core dostaje potwierdzenie dopiero dla zleceń z pustą kolejką plików. Zakres `core:data_requests.write` ma osobny token w `core.ts`.

## Co znika, a co zostaje

| Dane                                                                                                             | Od razu                   | Po terminie               |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------- |
| Szkice (`DRAFT`) i odrzucone wydatki (`REJECTED`) z pozycjami, historią i dokumentami                            | znikają                   | już ich nie ma            |
| Notatki o dawnym odrzuceniu (zdarzenia `REJECTED`) na pozostałych wydatkach                                      | znikają                   | już ich nie ma            |
| Wpisy skrzynki (`inbox_items`) odbiorcy oraz sesje przeglądarki (`auth.sessions`)                                | znikają                   | już ich nie ma            |
| Wydatki `SUBMITTED`, `APPROVED` i `SETTLED` z dokumentami, opisami i numerami dokumentów                         | zostają                   | bez plików i opisów       |
| `expenses.description`, `expenses.document_number`, `expense_lines.description`, wszystkie `expense_events.note` | zostają (poza `REJECTED`) | znikają (`NULL`)          |
| Kontrahent, kategoria, jednostka, data dokumentu i kwoty wydatków                                                | zostają                   | zostają do raportów firmy |

Powód zatrzymania to `ACCOUNTING_DOCUMENTS`. Termin liczy `documentRetentionUntil` z `@fynrafinance/contracts`, tak samo jak datę pokazywaną przy dokumentach: 31 grudnia szóstego roku po roku najpóźniejszego `document_date` spośród wydatków `SUBMITTED`, `APPROVED` i `SETTLED`. Brak takich wydatków daje puste `retained_until` i od razu `retention: null`. Gdy termin już minął, dane są czyszczone od razu podczas odbioru zdarzenia. Terminy z przepisów ustala właściciel projektu.

## Zasady

- Transakcja po `applyPersonRemovalScope(tx, organizationId, accountId)` ustawia `app.organization_id`, `app.account_id` (dla polityk `own_inbox_select` i `own_draft_delete`) oraz `app.removed_account_id`. Samo ustawienie zmiennej nie wystarcza: polityki wymagają zlecenia w `person_removals`.
- Polityka `own_draft_delete` w zwykłej transakcji pozwala usunąć tylko własny szkic `DRAFT`, a w transakcji usuwania danych tylko `DRAFT` i `REJECTED` osoby ze zleceniem. Wydatków `SUBMITTED`, `APPROVED` i `SETTLED` baza nie pozwala usunąć nigdy.
- `expense_events` ma `GRANT UPDATE ("note")` oraz polityki dopuszczającą i restrykcyjną `FOR UPDATE`, które wymagają zlecenia dla autora wydatku i `note IS NULL`; innej kolumny ani innego tekstu nie da się zapisać.
- `inbox_items` ma `GRANT DELETE` z restrykcyjną polityką `FOR DELETE` dla własnego konta ze zleceniem.
- Nigdy nie loguj danych osoby, treści notatek, nazw plików ani kluczy magazynu. Błąd jednego pliku w `deleteRemovedFiles()` nie zatrzymuje pozostałych i trafia do logu tylko z numerem zlecenia i nazwą błędu.
- Złożony wydatek usuniętej osoby kierownik może nadal zaakceptować, odrzucić i rozliczyć; gdy autor nie ma już konta w katalogu Core, `notifyExpenseDecided` pomija e-mail do niego.
- Nowa tabela z danymi osoby: dopisz ją do `removePersonInTx` albo `purgeRetainedExpenses` i do tabeli powyżej.

Testy: `apps/web/test/person-removals-db.test.ts` (PostgreSQL i atrapa Core) oraz `apps/web/test/person-removals.test.ts` (testy jednostkowe bez bazy).
