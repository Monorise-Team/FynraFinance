# Eksport danych firmy (K-26, ADR-0120)

Przykład: Anna, Owner Acme, zleca eksport w Portalu. FynraFinance odbiera swoją część, pakuje kategorie, wydatki, przychody, budżety, ostrzeżenia budżetów oraz dokumenty całej firmy do `fynrafinance-1.zip` i wysyła plik do magazynu Core. Anna pobiera archiwum w Portalu i otwiera tabele w Excelu.

## Przebieg

1. Core wysyła `organization.data_export.requested`. `event-feed.ts` tylko budzi pętlę i niczego nie zapisuje.
2. `startDataExports` (`createDataExports` z `@monorise-team/sdk/exports`) odbiera część z Core (klient `getDataRequestsCoreClient()` z osobnym tokenem `core:data_requests.write`), pakuje dane, wysyła archiwum i potwierdza część. Bez zdarzenia pyta Core co `FYNRAFINANCE_DATA_EXPORTS_INTERVAL_MS` (domyślnie 5 minut, `0` wyłącza).
3. Po błędzie część wraca z Core, gdy minie jej dzierżawa (30 minut). W logu jest tylko numer eksportu i opis typu błędu, bez danych firmy, nazw plików, kluczy magazynu ani adresów.

## Zawartość

| Tabela                   | Co zawiera                                                             |
| ------------------------ | ---------------------------------------------------------------------- |
| `kategorie-wydatkow`     | kategorie wydatków firmy, także wyłączone                              |
| `wydatki`                | wydatki ze stanem, osobą, kontrahentem, sumami i rozliczeniem          |
| `pozycje-wydatkow`       | pozycje wydatków w walucie dokumentu i w złotych                       |
| `historia-wydatkow`      | zdarzenia na wydatkach: kto, kiedy i co zrobił                         |
| `dokumenty-wydatkow`     | metadane dokumentów wydatków i ich ścieżki w archiwum                  |
| `kategorie-przychodow`   | kategorie przychodów firmy, także wyłączone                            |
| `przychody`              | przychody firmy z klientem, kategorią, kursem i sumami                 |
| `pozycje-przychodow`     | pozycje przychodów w walucie dokumentu i w złotych                     |
| `dokumenty-przychodow`   | metadane dokumentów przychodów i ich ścieżki w archiwum                |
| `budzety`                | budżety jednostek firmy na miesiąc, kwartał albo rok w złotych netto   |
| `ostrzezenia-budzetow`   | ostrzeżenia o przekroczeniu 80% albo 100% budżetu                      |
| `projekty-kivotasks`     | projekty odebrane z KivoTasks, które można wskazać przy dokumentach    |
| `koszty-pracy`           | sumy kosztów pracy firmy z HiraHR za każdy miesiąc                     |
| `koszty-pracy-jednostek` | sumy kosztów pracy na jednostki                                        |
| `koszty-pracy-projektow` | sumy kosztów pracy na projekty                                         |
| `ustawienia-firmy`       | ustawienia FynraFinance dla całej firmy; pusta tabela oznacza domyślne |

Faktura za Monorise ma w kolumnach osób „Monorise”, a wydatki kolumny „Numer KSeF” i „Korekta faktury”.

Pliki dokumentów trafiają do folderów `dokumenty/wydatki/<numer albo id wydatku>/<nazwa pliku>` oraz `dokumenty/przychody/<numer albo id przychodu>/<nazwa pliku>`. Każda tabela jest w CSV i JSON. Kwoty są w jednostkach głównych (dwa miejsca po przecinku), przeliczane z groszy na liczbach całkowitych przez `minorToMajor` (`apps/web/src/server/csv.ts`), bez dzielenia zmiennoprzecinkowego.

Imiona i nazwiska pochodzą z katalogu Core (`listProductDirectoryEmployees`). Dla usuniętej osoby, której dokumenty trzeba przechowywać, Core zwraca już zamaskowany opis (np. „Usunięta osoba #1”), więc wydatki i dokumenty pozostają w eksporcie pod tą zamaskowaną nazwą. Gdy firma nie ma już dostępu do FynraFinance (Core zwraca `403` albo `404`), zostają same identyfikatory, które łączą się z częścią Core.

## Czego celowo nie eksportujemy

- `Session`: sesje i zaszyfrowane tokeny.
- `EventFeedCursor`, `ProcessedEvent`: stan techniczny odbioru zdarzeń.
- `ExchangeRate`: publiczne kursy NBP, wspólne dla wszystkich firm.
- `InboxItem`: osobista skrzynka powiadomień (przekroczenia budżetów są w tabeli `ostrzezenia-budzetow`).
- `DocumentOrganization`: lista techniczna firm do przeliczania zużycia miejsca na pliki.
- `PersonRemoval`: stan zleceń, które eksportuje Core.
- `PersonRemovalFile`: kolejka techniczna usuwania plików po usunięciu danych osoby.
- `MonoriseInvoiceImport`: kolejka techniczna; same faktury eksportuje Core.
- `LaborCostPart`: części miesiąca kosztów pracy, które czekają na komplet.
- `CompanyRemoval`: znacznik firmy, której dane już usunięto.

W żadnej tabeli nie eksportujemy klucza obiektu w magazynie (`storageKey`).

## Zasady

- Dane czyta tylko `withCompanyExport` z `@fynrafinance/db`: transakcja tylko do odczytu (`SET TRANSACTION READ ONLY`), zakres jednej firmy i puste konto, strony po 500 wierszy.
- Pliki są czytane z magazynu pojedynczo. Brak obiektu (`404`) nie zatrzymuje eksportu: wiersz zostaje w tabeli ze znacznikiem `fileIncluded: false` i pustą ścieżką. Inny błąd magazynu przerywa próbę, żeby pętla mogła ją ponowić.
- Dokumenty wydatków należące do osoby, której dane usunięto, ale prawo nakazuje je przechowywać, eksportujemy tak samo jak pozostałe, z zamaskowanym nazwiskiem z katalogu Core.
- Nową tabelę w bazie dopisz do `writeCompanyTables` (`apps/web/src/server/data-export-tables.ts`) i `EXPORTED_MODELS` albo do `NOT_EXPORTED_MODELS` z powodem (`apps/web/src/server/data-exports.ts`). Pilnuje tego test porównujący listę modeli Prisma.

Testy: `apps/web/test/data-exports-db.test.ts` (PostgreSQL i atrapa Core) oraz `apps/web/test/data-exports.test.ts` (testy jednostkowe bez bazy).
