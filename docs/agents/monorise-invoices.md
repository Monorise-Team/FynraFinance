# Faktury za Monorise jako wydatki (K-20, ADR-0127)

Przykład: Acme dostaje fakturę za abonament. Po kilkunastu sekundach jest ona w FynraFinance jako wydatek z kwotami, numerem KSeF i plikiem PDF. Pierwszą uzupełnia księgowa Ewa: wybiera „Biuro” i „Oprogramowanie”. Następne dostają to samo i od razu czekają na akceptację kierownika.

## Skąd się bierze wydatek

1. Core wysyła `billing.invoice.created`. `event-feed.ts` w tej samej transakcji tylko dopisuje numer faktury do kolejki `monorise_invoice_imports` (`enqueueMonoriseInvoice`).
2. Pętla `startMonoriseInvoiceImports` (`apps/web/src/server/monorise-invoices.ts`, `FYNRAFINANCE_MONORISE_INVOICES_INTERVAL_MS`, domyślnie 15 s, `0` wyłącza) pobiera fakturę z Core (`getProductInvoice`, osobny token z samym `core:invoices.read`) i jej PDF, a potem zapisuje wydatek w transakcji bez osoby (`withOrganizationSystem`).
3. Po błędzie faktura wraca do kolejki po 2 minutach, potem coraz później, najwyżej co 6 godzin. Po 30 dniach albo gdy Core jej nie zna, kolejka ją pomija. W logu jest tylko numer faktury w Core i typ błędu.

Wydatek nie powstaje, gdy firma ma wyłączone automatyczne faktury, została usunięta albo ma już złożony wydatek z tym numerem KSeF. Faktura w walucie, której FynraFinance nie obsługuje, czeka w kolejce z ostrzeżeniem w logu. Starszych faktur, sprzed wprowadzenia tej funkcji, nie dodajemy.

## Zasady

- **Bez autora.** `source` to `MONORISE`, `accountId` jest puste, a `authorName` to „Monorise” (`MONORISE_AUTHOR_NAME`). Nikt nie jest autorem, więc fakturę może zaakceptować każda osoba z `expenses.approve` w jednostce, także Owner w jednoosobowej firmie.
- **Kto prowadzi fakturę.** `isExpenseKeeper` w `expenses-access.ts`: osoba z `entries.manage` w zakresie całej firmy widzi ją jako „Do uzupełnienia”, uzupełnia, składa i wycofuje. Pozostałe osoby widzą fakturę dopiero po złożeniu, na zwykłych zasadach.
- **Jednostka i kategoria.** Zmienić można tylko je, a po złożeniu także projekt ([labor-costs.md](labor-costs.md)). Przy złożeniu dostają je też pozostałe czekające faktury. Następna faktura bierze je z ostatnio złożonej, a korekta z poprawianej faktury. Gdy jednostkę zamknięto albo kategorię wyłączono, faktura znowu czeka na uzupełnienie.
- **Danych z faktury nie da się zmienić.** Sprzedawcy, numeru, daty, kwot i pliku PDF pilnuje też baza (`guard_expense_source`, `guard_expense_line`, `monorise_document_delete`). Takiego wydatku nie da się usunąć.
- **Odrzucenie.** Faktura wraca do osoby, która ją prowadzi. E-mail dostaje ten, kto ostatnio uzupełnił fakturę za Monorise, o ile nadal ma uprawnienie. Zanim ktoś uzupełni pierwszą, e-maila nie ma, a informuje o niej banner w aplikacji.
- **Korekta** to osobny wydatek z kwotą różnicy, także ujemną (`correction`, `correctedInvoiceIds`). Karty faktury i korekty mają do siebie linki. Raporty i budżety wyrównują się same, więc `spentAmount` i `pendingAmount` mogą być ujemne. Osoba nadal wpisuje tylko kwoty większe od zera.
- **Kwoty** mają pozycję na każdą stawkę VAT. Korekta bez zmiany kwot ma jedną pozycję z zerem i stawką `np`.
- **Miejsce na pliki.** PDF liczy się do limitu firmy, ale faktura od Monorise wejdzie także po jego przekroczeniu.

## Numer KSeF i duplikaty

- Pole „Numer KSeF” ma każdy wydatek, także dodany ręcznie. Serwer zapisuje go wielkimi literami i bez zbędnego myślnika (`KsefNumber` w `packages/contracts/src/expenses.ts`).
- Ten sam numer może być w firmie tylko raz (`409 CONFLICT`). Szkic i odrzucony wydatek osoby nie zajmują numeru.
- „Możliwy duplikat” (`possibleDuplicate`) pokazuje się, gdy zgadza się NIP i numer dokumentu, a co najmniej jednemu z wydatków brakuje numeru KSeF. To tylko ostrzeżenie. Podobne wydatki, które osoba może zobaczyć, są na karcie (`expense-relations.ts`).

## Wyłącznik

`GET` i `PATCH /api/v1/settings` (`monoriseInvoices`, domyślnie włączone) wymagają `settings.manage` w zakresie całej firmy. Przełącznik jest w „Ustawieniach”, w sekcji „Faktury za Monorise” (`#ustawienia/faktury`). Dotyczy następnych faktur: istniejące wydatki zostają, a faktur pominiętych w czasie wyłączenia FynraFinance później nie dodaje.

## Ekran

- `InvoicesToCompleteBanner.tsx`: „Faktury za Monorise czekają na uzupełnienie” w „Moich wydatkach” i „Wydatkach”. „Pokaż” otwiera „Wydatki” z filtrem „Do uzupełnienia” (`toComplete=true`: szkice i odrzucone).
- `InvoiceCompletionDialog.tsx`: wybór jednostki i kategorii, a potem złożenie do akceptacji.
- `ExpenseDetailDialog.tsx`: kwoty według stawek VAT, numer KSeF, ostrzeżenie o duplikacie i linki do powiązanych wydatków.

## Próba lokalna

MonoriseCore musi mieć ustawienia faktur (`CORE_BILLING_SELLER_TAX_ID`, `CORE_KSEF_ALLOW_TEST`). Fakturę dodaje operator w MonoriseAdmin („Dodaj fakturę” przy danej firmie). Gdy FynraFinance działa, wydatek pojawia się po kilkunastu sekundach.

Testy: `apps/web/test/monorise-invoices.test.ts` (PostgreSQL i atrapa Core) i `packages/db/test/monorise-invoices.test.ts` (reguły bazy).
