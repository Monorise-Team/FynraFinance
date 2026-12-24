-- Baza fynra_finance i jej role (ADR-0037, ADR-0096), tak jak w MonoriseCore i AvenMail:
-- - fynra_finance_owner jest właścicielem tabel i uruchamia migracje,
-- - fynra_finance_app to rola aplikacji: nie jest właścicielem tabel i nie ma BYPASSRLS, więc RLS obowiązuje ją zawsze.
-- Hasła tylko do pracy lokalnej i CI; na serwerze role i hasła zakłada infrastruktura.
CREATE ROLE fynra_finance_owner LOGIN PASSWORD 'fynra_finance_owner';
CREATE ROLE fynra_finance_app LOGIN PASSWORD 'fynra_finance_app';
-- Konto główne RDS nie jest superużytkownikiem: bazę dla innej roli założy tylko jako jej członek
GRANT fynra_finance_owner TO CURRENT_USER;
CREATE DATABASE fynra_finance OWNER fynra_finance_owner;
-- Osobna baza testów lokalnych, żeby testy nie mieszały danych z pracą w przeglądarce
CREATE DATABASE fynra_finance_test OWNER fynra_finance_owner;
