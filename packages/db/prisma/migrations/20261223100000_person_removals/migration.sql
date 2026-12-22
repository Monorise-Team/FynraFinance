-- Usunięcie danych osoby (K-26, ADR-0120).
--
-- Core zleca usunięcie, a FynraFinance od razu usuwa szkice, odrzucone wydatki (z plikami przez kolejkę),
-- wpisy skrzynki, sesje oraz powód odrzucenia i notatki zdarzeń REJECTED na zatrzymanych wydatkach.
-- Wydatki SUBMITTED, APPROVED i SETTLED zostają na 5 lat po roku ostatniego dokumentu, a po terminie znikają ich
-- dokumenty i opisy; kwoty zostają do raportów firmy.
-- Baza pilnuje, że:
--   1. samo ustawienie zmiennej transakcji bez zlecenia w "person_removals" nic nie daje,
--   2. wydatków SUBMITTED, APPROVED i SETTLED nie da się usunąć nigdy, także w transakcji usuwania danych,
--   3. notatkę w "expense_events" da się zmienić wyłącznie na NULL i wyłącznie w transakcji ze zleceniem dla autora wydatku.

-- Zlecenia: tylko identyfikatory i daty, dlatego bez RLS, jak "processed_events" i "document_organizations".
CREATE TABLE "public"."person_removals" (
    "request_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "account_id" UUID,
    "retained_until" DATE,
    "confirmed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "person_removals_pkey" PRIMARY KEY ("request_id")
);

CREATE UNIQUE INDEX "person_removals_organization_id_employee_id_key" ON "public"."person_removals"("organization_id", "employee_id");
CREATE INDEX "person_removals_organization_id_account_id_idx" ON "public"."person_removals"("organization_id", "account_id");

REVOKE ALL ON "public"."person_removals" FROM fynra_finance_app;
GRANT SELECT, INSERT, UPDATE ON "public"."person_removals" TO fynra_finance_app;

-- Kolejka plików do usunięcia z magazynu S3 po usunięciu wierszy z bazy: tylko identyfikatory, bez RLS.
CREATE TABLE "public"."person_removal_files" (
    "storage_key" TEXT NOT NULL,
    "request_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "person_removal_files_pkey" PRIMARY KEY ("storage_key")
);

CREATE INDEX "person_removal_files_request_id_idx" ON "public"."person_removal_files"("request_id");

ALTER TABLE "public"."person_removal_files" ADD CONSTRAINT "person_removal_files_request_id_fkey"
    FOREIGN KEY ("request_id") REFERENCES "public"."person_removals"("request_id") ON DELETE CASCADE ON UPDATE CASCADE;

REVOKE ALL ON "public"."person_removal_files" FROM fynra_finance_app;
GRANT SELECT, INSERT, DELETE ON "public"."person_removal_files" TO fynra_finance_app;

-- ── Kontekst transakcji (applyPersonRemovalScope w @fynrafinance/db) ─────────────────────────────
-- app.removed_account_id = '<uuid>' w firmie z app.organization_id (razem z app.account_id ustawionym na dawne konto).
-- Samo ustawienie nie wystarcza; funkcje wymagają zlecenia w "person_removals".
CREATE FUNCTION "public"."current_removed_account_id"() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.removed_account_id', true), '')::uuid $$;

CREATE FUNCTION "public"."is_person_removal"("target_organization_id" uuid, "target_account_id" uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT COALESCE(
      "target_organization_id" = "public"."current_organization_id"()
      AND "target_account_id" = "public"."current_removed_account_id"()
      AND EXISTS (
        SELECT 1 FROM "public"."person_removals" r
        WHERE r."organization_id" = "target_organization_id"
          AND r."account_id" = "target_account_id"
      ), false) $$;

CREATE FUNCTION "public"."is_removed_expense"("target_organization_id" uuid, "target_expense_id" uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT COALESCE(
      "public"."current_removed_account_id"() IS NOT NULL
      AND "target_organization_id" = "public"."current_organization_id"()
      AND EXISTS (
        SELECT 1 FROM "public"."expenses" e
        WHERE e."organization_id" = "target_organization_id"
          AND e."id" = "target_expense_id"
          AND e."account_id" = "public"."current_removed_account_id"()
          AND "public"."is_person_removal"(e."organization_id", e."account_id")
      ), false) $$;

-- ── Wydatki: usuwanie DRAFT i REJECTED w transakcji ze zleceniem ─────────────────────────────────
-- Zwykła transakcja (bez app.removed_account_id) nadal usuwa tylko własny szkic DRAFT.
-- W transakcji usuwania danych (gdy app.removed_account_id jest ustawione) usunięcie wymaga zlecenia w person_removals
-- i obejmuje wyłącznie stany DRAFT i REJECTED. Wydatki SUBMITTED, APPROVED i SETTLED pozostają nieusuwalne zawsze.
DROP POLICY "own_draft_delete" ON "public"."expenses";
CREATE POLICY "own_draft_delete" ON "public"."expenses" AS RESTRICTIVE FOR DELETE
  USING (
    (
      "public"."current_removed_account_id"() IS NULL
      AND "status" = 'DRAFT'
      AND "account_id" = "public"."current_account_id"()
    )
    OR (
      "status" IN ('DRAFT', 'REJECTED')
      AND "account_id" = "public"."current_account_id"()
      AND "public"."is_person_removal"("organization_id", "account_id")
    )
  );

-- ── Historia wydatków: czyszczenie wyłącznie kolumny "note" na NULL ──────────────────────────────
-- Istniejąca polityka organization_isolation wymaga w WITH CHECK actor_account_id = current_account_id(),
-- a zdarzenia REJECTED czy RATE_CHANGED wpisuje kierownik albo księgowość. Dlatego obok polityki restrykcyjnej
-- dodajemy politykę dopuszczającą FOR UPDATE o tym samym warunku (zlecenie dla autora wydatku i note IS NULL).
GRANT UPDATE ("note") ON "public"."expense_events" TO fynra_finance_app;

CREATE POLICY "person_removal_event_note_update" ON "public"."expense_events" FOR UPDATE
  USING ("public"."is_removed_expense"("organization_id", "expense_id"))
  WITH CHECK ("note" IS NULL AND "public"."is_removed_expense"("organization_id", "expense_id"));

CREATE POLICY "person_removal_event_note_only" ON "public"."expense_events" AS RESTRICTIVE FOR UPDATE
  USING ("public"."is_removed_expense"("organization_id", "expense_id"))
  WITH CHECK ("note" IS NULL AND "public"."is_removed_expense"("organization_id", "expense_id"));

-- ── Skrzynka: usuwanie wpisów osoby tylko w transakcji ze zleceniem ──────────────────────────────
GRANT DELETE ON "public"."inbox_items" TO fynra_finance_app;

CREATE POLICY "person_removal_inbox_delete" ON "public"."inbox_items" AS RESTRICTIVE FOR DELETE
  USING (
    "recipient_account_id" = "public"."current_account_id"()
    AND "recipient_account_id" = "public"."current_removed_account_id"()
    AND "public"."is_person_removal"("organization_id", "recipient_account_id")
  );
