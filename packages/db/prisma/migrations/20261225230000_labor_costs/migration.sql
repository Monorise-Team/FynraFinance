-- K-19 (ADR-0128): koszty pracy w sumach na jednostki i projekty oraz rentowność projektów.
--
-- Z innych aplikacji przychodzą tylko:
--   1. nazwa i stan projektu z KivoTasks (do wyboru przy wydatku i przychodzie),
--   2. suma kosztów pracy miesiąca z HiraHR, zawsze co najmniej trzech osób i bez wskazania, kto to jest.
-- Obie rzeczy zapisuje tylko odbiór zdarzeń, czyli transakcja firmy bez osoby.

CREATE TABLE "public"."kivotasks_projects" (
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "archived" BOOLEAN NOT NULL,
    "resource_version" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "kivotasks_projects_pkey" PRIMARY KEY ("organization_id", "project_id"),
    CONSTRAINT "kivotasks_projects_version_check" CHECK ("resource_version" > 0)
);

-- Części miesiąca, który nie doszedł jeszcze w całości. Znikają, gdy miesiąc jest kompletny.
CREATE TABLE "public"."labor_cost_parts" (
    "organization_id" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "part" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "labor_cost_parts_pkey" PRIMARY KEY ("organization_id", "month", "revision", "part"),
    CONSTRAINT "labor_cost_parts_month_check" CHECK ("month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT "labor_cost_parts_numbers_check" CHECK ("revision" > 0 AND "part" > 0)
);

-- Ostatnia kompletna wersja miesiąca; nowsza zastępuje poprzednią
CREATE TABLE "public"."labor_cost_months" (
    "organization_id" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "amount" BIGINT NOT NULL,
    "employee_count" INTEGER NOT NULL,
    "missing_count" INTEGER NOT NULL,
    "units" JSONB NOT NULL,
    "projects" JSONB NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "labor_cost_months_pkey" PRIMARY KEY ("organization_id", "month"),
    CONSTRAINT "labor_cost_months_month_check" CHECK ("month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT "labor_cost_months_currency_check" CHECK ("currency" = 'PLN'),
    -- Kwota poniżej 10^14 groszy, bezpiecznie dla number w JavaScript, a za każdą sumą stoją co najmniej trzy osoby
    CONSTRAINT "labor_cost_months_numbers_check" CHECK (
        "revision" > 0 AND "amount" >= 0 AND "amount" < 100000000000000
        AND "employee_count" >= 3 AND "missing_count" >= 0
    ),
    CONSTRAINT "labor_cost_months_rows_check" CHECK (
        jsonb_typeof("units") = 'array' AND jsonb_typeof("projects") = 'array'
    )
);

-- ── Kategoria „koszty pracy” i projekt przy wydatku i przychodzie ─────────────────────────────────
ALTER TABLE "public"."expense_categories" ADD COLUMN "labor_cost" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "public"."expenses" ADD COLUMN "project_id" UUID;
ALTER TABLE "public"."expenses" ADD CONSTRAINT "expenses_organization_id_project_id_fkey"
    FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."kivotasks_projects"("organization_id", "project_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "expenses_organization_id_project_id_idx" ON "public"."expenses"("organization_id", "project_id");

ALTER TABLE "public"."incomes" ADD COLUMN "project_id" UUID;
ALTER TABLE "public"."incomes" ADD CONSTRAINT "incomes_organization_id_project_id_fkey"
    FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."kivotasks_projects"("organization_id", "project_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "incomes_organization_id_project_id_idx" ON "public"."incomes"("organization_id", "project_id");

-- ── Uprawnienia i polityki RLS ────────────────────────────────────────────────────────────────────
-- Każda polityka zezwalająca zaczyna się od warunku firmy, inaczej baza nie używa indeksów po "organization_id".
DO $$
DECLARE
  "name" text;
BEGIN
  FOREACH "name" IN ARRAY ARRAY['kivotasks_projects', 'labor_cost_parts', 'labor_cost_months'] LOOP
    EXECUTE format('REVOKE ALL ON "public".%I FROM fynra_finance_app', "name");
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON "public".%I TO fynra_finance_app', "name");
    EXECUTE format('ALTER TABLE "public".%I ENABLE ROW LEVEL SECURITY', "name");
    EXECUTE format('ALTER TABLE "public".%I FORCE ROW LEVEL SECURITY', "name");
    EXECUTE format(
      'CREATE POLICY organization_read ON "public".%I FOR SELECT
         USING ("organization_id" = "public"."current_organization_id"())', "name");

    -- Zapisuje tylko odbiór zdarzeń (kontekst firmy bez osoby)
    EXECUTE format(
      'CREATE POLICY system_insert ON "public".%I FOR INSERT
         WITH CHECK ("organization_id" = "public"."current_organization_id"()
           AND "public"."current_account_id"() IS NULL)', "name");
    EXECUTE format(
      'CREATE POLICY system_update ON "public".%I FOR UPDATE
         USING ("organization_id" = "public"."current_organization_id"()
           AND "public"."current_account_id"() IS NULL)
         WITH CHECK ("organization_id" = "public"."current_organization_id"()
           AND "public"."current_account_id"() IS NULL)', "name");

    -- Usunięcie danych firmy po końcu umowy (ADR-0120): te same polityki co w "company_removals"
    EXECUTE format(
      'CREATE POLICY company_removal_select ON "public".%I FOR SELECT
         USING ("organization_id" = "public"."current_organization_id"()
           AND current_setting(''app.company_removal'', true) = ''on''
           AND "public"."is_company_removal"("organization_id"))', "name");
    EXECUTE format(
      'CREATE POLICY company_removal_delete ON "public".%I FOR DELETE
         USING ("organization_id" = "public"."current_organization_id"()
           AND current_setting(''app.company_removal'', true) = ''on''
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

-- Części skompletowanego miesiąca usuwa sam odbiór zdarzeń; projekty i miesiące znikają tylko razem z firmą
CREATE POLICY "system_delete" ON "public"."labor_cost_parts" FOR DELETE
  USING (
    "organization_id" = "public"."current_organization_id"()
    AND "public"."current_account_id"() IS NULL
  );
