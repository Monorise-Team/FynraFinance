-- Usunięcie danych firmy po końcu umowy (K-26, ADR-0120).
--
-- Core zleca usunięcie, a FynraFinance usuwa wszystkie wiersze firmy, także dokumenty księgowe zatrzymane po
-- usunięciu danych osoby: obowiązek przechowywania ma firma, a dostała je w eksporcie. Baza pilnuje, że:
--   1. usuwać może tylko transakcja w trybie usuwania jednej firmy, dla której jest wpis w "company_removals",
--   2. ten tryb pozwala wyłącznie czytać i usuwać, niczego nie zmienia.

-- Znacznik usuniętej firmy: tylko identyfikatory i data, bez RLS, jak "person_removals". Zostaje na stałe, żeby
-- spóźnione zdarzenie z innej aplikacji nie odtworzyło danych.
CREATE TABLE "public"."company_removals" (
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_removals_pkey" PRIMARY KEY ("organization_id")
);

REVOKE ALL ON "public"."company_removals" FROM fynra_finance_app;
GRANT SELECT, INSERT ON "public"."company_removals" TO fynra_finance_app;

-- ── Kontekst transakcji (withCompanyRemoval w @fynrafinance/db) ───────────────────────────────────
CREATE FUNCTION "public"."is_company_removal"("target_organization_id" uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT COALESCE(
      current_setting('app.company_removal', true) = 'on'
      AND "target_organization_id" = "public"."current_organization_id"()
      AND EXISTS (
        SELECT 1 FROM "public"."company_removals" r WHERE r."organization_id" = "target_organization_id"
      ), false) $$;

-- Ustawienie transakcji jest sprawdzane pierwsze, bo jest tanie: w zwykłych zapytaniach funkcja się nie wykonuje.
-- Polityki organization_isolation w FynraFinance działają FOR ALL, więc samo ustawienie app.organization_id dawałoby
-- dostęp także bez znacznika w company_removals oraz pozwalało na INSERT i UPDATE; przed tym chronią polityki
-- restrykcyjne company_removal_guard_*.
DO $$
DECLARE
  "name" text;
BEGIN
  FOREACH "name" IN ARRAY ARRAY[
    'expense_categories', 'expenses', 'expense_lines', 'expense_documents', 'expense_events',
    'income_categories', 'incomes', 'income_lines', 'income_documents',
    'budgets', 'budget_alerts', 'inbox_items'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY company_removal_select ON "public".%I FOR SELECT
         USING (current_setting(''app.company_removal'', true) = ''on''
           AND "public"."is_company_removal"("organization_id"))', "name");
    EXECUTE format(
      'CREATE POLICY company_removal_delete ON "public".%I FOR DELETE
         USING (current_setting(''app.company_removal'', true) = ''on''
           AND "public"."is_company_removal"("organization_id"))', "name");
    EXECUTE format(
      'CREATE POLICY company_removal_guard_select ON "public".%I AS RESTRICTIVE FOR SELECT
         USING (COALESCE(current_setting(''app.company_removal'', true), '''') <> ''on''
           OR "public"."is_company_removal"("organization_id"))', "name");
    EXECUTE format(
      'CREATE POLICY company_removal_guard_delete ON "public".%I AS RESTRICTIVE FOR DELETE
         USING (COALESCE(current_setting(''app.company_removal'', true), '''') <> ''on''
           OR "public"."is_company_removal"("organization_id"))', "name");
    EXECUTE format(
      'CREATE POLICY company_removal_guard_insert ON "public".%I AS RESTRICTIVE FOR INSERT
         WITH CHECK (COALESCE(current_setting(''app.company_removal'', true), '''') <> ''on'')', "name");
    EXECUTE format(
      'CREATE POLICY company_removal_guard_update ON "public".%I AS RESTRICTIVE FOR UPDATE
         USING (COALESCE(current_setting(''app.company_removal'', true), '''') <> ''on'')
         WITH CHECK (COALESCE(current_setting(''app.company_removal'', true), '''') <> ''on'')', "name");
  END LOOP;
END;
$$;

-- ── Istniejące polityki restrykcyjne FOR SELECT i FOR DELETE ──────────────────────────────────────
-- Poza trybem usuwania firmy warunki zostają dokładnie takie jak dotychczas. Polityk FOR INSERT i FOR UPDATE
-- nie zmieniamy.
ALTER POLICY "own_draft_delete" ON "public"."expenses"
  USING (
    (current_setting('app.company_removal', true) = 'on' AND "public"."is_company_removal"("organization_id"))
    OR (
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
    )
  );

ALTER POLICY "own_inbox_select" ON "public"."inbox_items"
  USING (
    (current_setting('app.company_removal', true) = 'on' AND "public"."is_company_removal"("organization_id"))
    OR ("recipient_account_id" = "public"."current_account_id"())
  );

ALTER POLICY "person_removal_inbox_delete" ON "public"."inbox_items"
  USING (
    (current_setting('app.company_removal', true) = 'on' AND "public"."is_company_removal"("organization_id"))
    OR (
      "recipient_account_id" = "public"."current_account_id"()
      AND "recipient_account_id" = "public"."current_removed_account_id"()
      AND "public"."is_person_removal"("organization_id", "recipient_account_id")
    )
  );

-- ── Tabele bez prawa DELETE dla roli aplikacji ────────────────────────────────────────────────────
-- Do tej pory rola aplikacji nie mogła usuwać zdarzeń wydatków ani ostrzeżeń budżetów. Teraz pozwala na to tylko
-- tryb usuwania firmy (kaskada klucza obcego przy usuwaniu szkicu albo budżetu omija RLS i działa bez zmian).
GRANT DELETE ON "public"."expense_events" TO fynra_finance_app;
CREATE POLICY "company_removal_only_delete" ON "public"."expense_events" AS RESTRICTIVE FOR DELETE
  USING ("public"."is_company_removal"("organization_id"));

GRANT DELETE ON "public"."budget_alerts" TO fynra_finance_app;
CREATE POLICY "company_removal_only_delete" ON "public"."budget_alerts" AS RESTRICTIVE FOR DELETE
  USING ("public"."is_company_removal"("organization_id"));

-- Zlecenia usunięcia danych osób nie mają RLS, więc pilnuje ich wyzwalacz.
GRANT DELETE ON "public"."person_removals" TO fynra_finance_app;
CREATE FUNCTION "public"."guard_person_removal_delete"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NOT "public"."is_company_removal"(OLD."organization_id") THEN
    RAISE EXCEPTION 'Zlecenie usunięcia danych osoby znika tylko razem z firmą';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER "person_removals_delete_guard"
  BEFORE DELETE ON "public"."person_removals"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."guard_person_removal_delete"();
