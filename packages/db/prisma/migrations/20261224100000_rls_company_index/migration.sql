-- Indeksy firmy przy odczycie (K-26, ADR-0120).
--
-- Baza łączy polityki jednej operacji przez OR. Gdy każda zaczyna się od tego samego warunku firmy, wyciąga go przed OR
-- i używa indeksów po "organization_id". Polityki usuwania nie miały go na początku, więc zwykły odczyt przeglądał
-- wiersze wszystkich firm. Znaczenie polityk się nie zmienia: ich funkcje i tak sprawdzają bieżącą firmę.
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
      'ALTER POLICY company_removal_select ON "public".%I
         USING ("organization_id" = "public"."current_organization_id"()
           AND current_setting(''app.company_removal'', true) = ''on''
           AND "public"."is_company_removal"("organization_id"))', "name");
    EXECUTE format(
      'ALTER POLICY company_removal_delete ON "public".%I
         USING ("organization_id" = "public"."current_organization_id"()
           AND current_setting(''app.company_removal'', true) = ''on''
           AND "public"."is_company_removal"("organization_id"))', "name");
  END LOOP;
END;
$$;
