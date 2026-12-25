# Tryb wsparcia (K-24, ADR-0119)

Operator Monorise ogląda dane firmy za zgodą Ownera, tylko do odczytu i do końca zgody. Przykład: Anna z Acme zgłasza, że budżet oddziału Kraków pokazuje złą kwotę, i daje dostęp na 48 godzin. Operator otwiera FynraFinance Acme i ogląda budżet i wydatki oddziału, a Acme widzi w dzienniku, co obejrzał.

Zasad logowania, odczytu i dziennika pilnuje opcja `support` w `createWebAuth` (`apps/web/src/server/auth.ts`). Opisuje je README paczki `@monorise-team/auth`.

## Kto to jest

- `requireUser` zwraca wtedy `caller.support` (`{ grantId, operatorId, expiresAt }`) i `caller.readOnly = true`.
- `accountId` i `employeeId` to identyfikator wejścia, a nie osoba z firmy. Nie zapisuj ich i nie szukaj po nich w katalogu.
- Core API nie przyjmuje tokenu operatora. Dane z Core pobieraj klientem maszynowym (`getMachineCoreClient`), tak jak `getSupportProfile` w `core.ts` i `listCoreUnits` w `core-directory.ts`.

## Co widzi

- Trzy uprawnienia z `support: true` w `packages/contracts/src/permissions.ts`: `expenses.read`, `budgets.read` i `reports.read`, w zakresie całej firmy.
- Tylko trasy z `SUPPORT_ROUTES` w `routes.ts`: wydatki z wpływem na budżet, przychody, budżety, raport, kategorie i jednostki.
- Zamknięte są pliki dokumentów, plik CSV raportu, eksport dla biura rachunkowego, skrzynka, ustawienia firmy, koszty pracy i projekty ([labor-costs.md](labor-costs.md)). Na karcie wydatku widać nazwę pliku, ale nie da się go otworzyć.
- Szkice widzi tylko autor, a czekające faktury za Monorise tylko osoba, która je uzupełnia, więc operator ich nie zobaczy.

## Dziennik firmy

Odczyt zapisuje `recordAuditEntry` z opcją `required`: bez wpisu nie ma danych (503), a każde obejrzenie ma własny `Idempotency-Key`. Zwykłe wpisy (np. usunięty przychód) działają jak wcześniej: awaria Core nie cofa operacji.

## Czego pilnuje baza

`withUser` z `actor.readOnly` zaczyna transakcję od `SET TRANSACTION READ ONLY`. Zapis przy okazji odczytu kończy się błędem, dlatego domyślne kategorie zakłada dopiero osoba z firmy (`if (!caller.readOnly)`). Nowa funkcja z `Actor` musi robić to samo.

## Nowa trasa

- Nowy `GET` jest dla operatora zamknięty (403), dopóki nie dopiszesz go do `SUPPORT_ROUTES`. Nie dopisuj plików, eksportów ani widoków osobistych.
- `summary` trasy jest nazwą widoku w dzienniku firmy.
- `support-mode-db.test.ts` otwiera każdą dozwoloną trasę na prawdziwych danych, a na zamkniętych oczekuje 403 bez wpisu w dzienniku.

## Ekran

`GET /api/v1/me` zwraca `support.expiresAt`, a `FynraFinanceShell` pokazuje `SupportBanner`.

- Ukryte są „Skrzynka”, „Moje wydatki”, „Przełącz konto” i przełącznik aplikacji. Ich adresy prowadzą do „Wydatków” (`supportView`).
- Dokumenty nie mają linków (`canOpenFiles`), a raport nie ma przycisku „Pobierz CSV” (`canDownload`).
- Co minutę i po powrocie do okna aplikacja sprawdza sesję. Po jej końcu operator widzi „Tryb wsparcia się skończył” zamiast ekranu logowania.
