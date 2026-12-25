-- Faktury za Monorise jako wydatki i numer KSeF przy każdym wydatku (K-20, ADR-0127).
--
-- Do tej pory baza pozwalała tworzyć wydatek tylko zalogowanej osobie i tylko z kwotą dodatnią. Dochodzą dwa wyjątki:
--   1. wydatek ze źródłem MONORISE, który dodaje serwer w transakcji bez osoby (withOrganizationSystem) i który nie ma
--      autora, więc nie jest niczyim „własnym” wydatkiem,
--   2. kwoty ujemne i zerowe w korekcie takiej faktury (kwota zerowa także w samej fakturze).
-- Osoba nie utworzy takiego wydatku ani nie zmieni danych z faktury, jej pozycji i pliku PDF; może wybrać jednostkę
-- i kategorię, ustawić kurs waluty oraz przeprowadzić wydatek przez akceptację i rozliczenie.

CREATE TYPE "public"."ExpenseSource" AS ENUM ('PERSON', 'MONORISE');

-- ── Wydatki ────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "public"."expenses"
    ALTER COLUMN "account_id" DROP NOT NULL,
    ADD COLUMN "source" "public"."ExpenseSource" NOT NULL DEFAULT 'PERSON',
    ADD COLUMN "ksef_number" TEXT,
    ADD COLUMN "monorise_invoice_id" UUID,
    ADD COLUMN "correction" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "corrected_invoice_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    ADD CONSTRAINT "expenses_ksef_number_check" CHECK (
        "ksef_number" IS NULL OR "ksef_number" ~ '^[0-9]{10}-[0-9]{8}-[0-9A-F]{12}-[0-9A-F]{2}$'
    ),
    -- Autora ma zawsze i tylko wydatek osoby; faktura za Monorise jest od razu kompletna poza jednostką i kategorią
    ADD CONSTRAINT "expenses_source_check" CHECK (
        ("source" = 'PERSON'
            AND "account_id" IS NOT NULL AND "monorise_invoice_id" IS NULL
            AND NOT "correction" AND cardinality("corrected_invoice_ids") = 0)
        OR ("source" = 'MONORISE'
            AND "account_id" IS NULL AND "employee_id" IS NULL
            AND "monorise_invoice_id" IS NOT NULL AND "ksef_number" IS NOT NULL
            AND "merchant_name" IS NOT NULL AND "document_number" IS NOT NULL AND "document_date" IS NOT NULL
            AND ("correction" OR cardinality("corrected_invoice_ids") = 0))
    );

-- Jedna faktura z Core to najwyżej jeden wydatek
CREATE UNIQUE INDEX "expenses_organization_id_monorise_invoice_id_key" ON "public"."expenses"("organization_id", "monorise_invoice_id");
-- Ten sam numer KSeF może być w firmie tylko raz. Szkic osoby i jej odrzucony wydatek nie zajmują numeru.
CREATE UNIQUE INDEX "expenses_organization_id_ksef_number_key" ON "public"."expenses"("organization_id", "ksef_number")
    WHERE "source" = 'MONORISE' OR "status" NOT IN ('DRAFT', 'REJECTED');
-- Szukanie możliwych duplikatów: numer dokumentu bez odstępów i wielkości liter (zapytanie w expense-relations.ts)
CREATE INDEX "expenses_organization_id_document_number_key_idx" ON "public"."expenses"("organization_id", upper(regexp_replace("document_number", '\s+', '', 'g')));

-- Czyta wydatek pod RLS bieżącej firmy, więc wydatek innej firmy zawsze daje false
CREATE FUNCTION "public"."is_monorise_expense"("target_organization_id" uuid, "target_expense_id" uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT EXISTS (
      SELECT 1 FROM "public"."expenses" e
      WHERE e."organization_id" = "target_organization_id"
        AND e."id" = "target_expense_id"
        AND e."source" = 'MONORISE'
    ) $$;

-- Wydatek osoby tworzy zawsze jego autor, a fakturę za Monorise tylko serwer w transakcji bez osoby
ALTER POLICY "own_expense_insert" ON "public"."expenses"
  WITH CHECK (
    ("source" = 'PERSON' AND "account_id" = "public"."current_account_id"())
    OR ("source" = 'MONORISE' AND "public"."current_account_id"() IS NULL)
  );

CREATE FUNCTION "public"."guard_expense_source"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF (NEW."id", NEW."organization_id", NEW."source", NEW."account_id", NEW."monorise_invoice_id", NEW."correction",
      NEW."corrected_invoice_ids")
    IS DISTINCT FROM
     (OLD."id", OLD."organization_id", OLD."source", OLD."account_id", OLD."monorise_invoice_id", OLD."correction",
      OLD."corrected_invoice_ids")
  THEN
    RAISE EXCEPTION 'Źródła i autora wydatku nie można zmienić';
  END IF;
  IF OLD."source" = 'MONORISE'
    AND (NEW."employee_id", NEW."merchant_name", NEW."merchant_tax_id", NEW."document_number", NEW."document_date",
         NEW."ksef_number", NEW."description", NEW."currency")
      IS DISTINCT FROM
        (OLD."employee_id", OLD."merchant_name", OLD."merchant_tax_id", OLD."document_number", OLD."document_date",
         OLD."ksef_number", OLD."description", OLD."currency")
  THEN
    RAISE EXCEPTION 'Danych z faktury za Monorise nie można zmienić';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "expenses_source_guard"
  BEFORE UPDATE ON "public"."expenses"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."guard_expense_source"();

-- ── Pozycje ────────────────────────────────────────────────────────────────────────────────────────
-- Znak kwoty zależy od wydatku, więc zamiast ograniczeń CHECK pilnuje go wyzwalacz niżej
ALTER TABLE "public"."expense_lines"
    DROP CONSTRAINT "expense_lines_amounts_check",
    DROP CONSTRAINT "expense_lines_pln_amounts_check",
    -- Brutto = netto + VAT, każda kwota poniżej 10^14 groszy (bezpiecznie dla number w JavaScript)
    ADD CONSTRAINT "expense_lines_amounts_check" CHECK (
        "gross_amount" = "net_amount" + "vat_amount"
        AND abs("net_amount") < 100000000000000 AND abs("vat_amount") < 100000000000000 AND abs("gross_amount") < 100000000000000
    ),
    -- Kwoty w złotych wszystkie albo żadna, z tą samą zasadą sumy
    ADD CONSTRAINT "expense_lines_pln_amounts_check" CHECK (
        ("net_amount_pln" IS NULL AND "vat_amount_pln" IS NULL AND "gross_amount_pln" IS NULL)
        OR (
            "net_amount_pln" IS NOT NULL AND "vat_amount_pln" IS NOT NULL AND "gross_amount_pln" IS NOT NULL
            AND "gross_amount_pln" = "net_amount_pln" + "vat_amount_pln"
            AND abs("net_amount_pln") < 100000000000000 AND abs("vat_amount_pln") < 100000000000000 AND abs("gross_amount_pln") < 100000000000000
        )
    );

CREATE FUNCTION "public"."guard_expense_line"() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  "from_monorise" boolean;
  "is_correction" boolean;
BEGIN
  -- Nieznany wydatek (także innej firmy) ma tu najostrzejsze zasady, a zatrzyma go klucz obcy
  SELECT e."source" = 'MONORISE', e."correction" INTO "from_monorise", "is_correction"
  FROM "public"."expenses" e
  WHERE e."organization_id" = NEW."organization_id" AND e."id" = NEW."expense_id";
  "from_monorise" := COALESCE("from_monorise", false);
  "is_correction" := COALESCE("is_correction", false);

  IF "from_monorise" THEN
    IF TG_OP = 'INSERT' AND "public"."current_account_id"() IS NOT NULL THEN
      RAISE EXCEPTION 'Pozycje faktury za Monorise dodaje tylko serwer';
    END IF;
    -- Zmienić można najwyżej kwoty w złotych, po ustawieniu kursu waluty
    IF TG_OP = 'UPDATE'
      AND (NEW."id", NEW."organization_id", NEW."expense_id", NEW."position", NEW."description", NEW."net_amount",
           NEW."vat_rate", NEW."vat_amount", NEW."gross_amount")
        IS DISTINCT FROM
          (OLD."id", OLD."organization_id", OLD."expense_id", OLD."position", OLD."description", OLD."net_amount",
           OLD."vat_rate", OLD."vat_amount", OLD."gross_amount")
    THEN
      RAISE EXCEPTION 'Pozycji faktury za Monorise nie można zmienić';
    END IF;
  END IF;

  IF LEAST(NEW."net_amount", NEW."vat_amount", NEW."gross_amount", NEW."net_amount_pln", NEW."vat_amount_pln",
           NEW."gross_amount_pln") < 0 AND NOT "is_correction"
  THEN
    RAISE EXCEPTION 'Kwota ujemna jest możliwa tylko w korekcie faktury za Monorise';
  END IF;
  IF (NEW."gross_amount" = 0 OR NEW."gross_amount_pln" = 0) AND NOT "from_monorise" THEN
    RAISE EXCEPTION 'Kwota brutto pozycji musi być większa od zera';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "expense_lines_guard"
  BEFORE INSERT OR UPDATE ON "public"."expense_lines"
  FOR EACH ROW
  EXECUTE FUNCTION "public"."guard_expense_line"();

-- Pozycje faktury za Monorise znikają tylko razem z firmą
CREATE POLICY "monorise_line_delete" ON "public"."expense_lines" AS RESTRICTIVE FOR DELETE
  USING (
    (current_setting('app.company_removal', true) = 'on' AND "public"."is_company_removal"("organization_id"))
    OR NOT "public"."is_monorise_expense"("organization_id", "expense_id")
  );

-- ── Dokumenty i historia ───────────────────────────────────────────────────────────────────────────
-- Plik i wpis bez osoby są tylko przy fakturze za Monorise i dodaje je tylko serwer. PDF faktury jest jedynym plikiem
-- takiego wydatku: osoba nic do niego nie dołączy i go nie usunie.
ALTER TABLE "public"."expense_documents" ALTER COLUMN "uploaded_by_account_id" DROP NOT NULL;
ALTER POLICY "organization_isolation" ON "public"."expense_documents"
  WITH CHECK (
    "organization_id" = "public"."current_organization_id"()
    AND "uploaded_by_account_id" IS NOT DISTINCT FROM "public"."current_account_id"()
    AND ("uploaded_by_account_id" IS NULL) = "public"."is_monorise_expense"("organization_id", "expense_id")
  );
CREATE POLICY "monorise_document_delete" ON "public"."expense_documents" AS RESTRICTIVE FOR DELETE
  USING (
    (current_setting('app.company_removal', true) = 'on' AND "public"."is_company_removal"("organization_id"))
    OR "uploaded_by_account_id" IS NOT NULL
  );

ALTER TABLE "public"."expense_events" ALTER COLUMN "actor_account_id" DROP NOT NULL;
ALTER POLICY "organization_isolation" ON "public"."expense_events"
  WITH CHECK (
    "organization_id" = "public"."current_organization_id"()
    AND "actor_account_id" IS NOT DISTINCT FROM "public"."current_account_id"()
    AND ("actor_account_id" IS NOT NULL OR "public"."is_monorise_expense"("organization_id", "expense_id"))
  );

-- ── Ustawienia firmy ───────────────────────────────────────────────────────────────────────────────
CREATE TABLE "public"."organization_settings" (
    "organization_id" UUID NOT NULL,
    "monorise_invoices_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "organization_settings_pkey" PRIMARY KEY ("organization_id")
);

REVOKE ALL ON "public"."organization_settings" FROM fynra_finance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."organization_settings" TO fynra_finance_app;

ALTER TABLE "public"."organization_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."organization_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY "organization_isolation" ON "public"."organization_settings"
  USING ("organization_id" = "public"."current_organization_id"())
  WITH CHECK ("organization_id" = "public"."current_organization_id"());
-- Wiersz znika tylko razem z firmą; tryb usuwania firmy tylko czyta i usuwa, jak w pozostałych tabelach
CREATE POLICY "company_removal_select" ON "public"."organization_settings" FOR SELECT
  USING ("organization_id" = "public"."current_organization_id"()
    AND current_setting('app.company_removal', true) = 'on'
    AND "public"."is_company_removal"("organization_id"));
CREATE POLICY "company_removal_delete" ON "public"."organization_settings" FOR DELETE
  USING ("organization_id" = "public"."current_organization_id"()
    AND current_setting('app.company_removal', true) = 'on'
    AND "public"."is_company_removal"("organization_id"));
CREATE POLICY "company_removal_only_delete" ON "public"."organization_settings" AS RESTRICTIVE FOR DELETE
  USING ("public"."is_company_removal"("organization_id"));
CREATE POLICY "company_removal_guard_select" ON "public"."organization_settings" AS RESTRICTIVE FOR SELECT
  USING (COALESCE(current_setting('app.company_removal', true), '') <> 'on'
    OR "public"."is_company_removal"("organization_id"));
CREATE POLICY "company_removal_guard_insert" ON "public"."organization_settings" AS RESTRICTIVE FOR INSERT
  WITH CHECK (COALESCE(current_setting('app.company_removal', true), '') <> 'on');
CREATE POLICY "company_removal_guard_update" ON "public"."organization_settings" AS RESTRICTIVE FOR UPDATE
  USING (COALESCE(current_setting('app.company_removal', true), '') <> 'on')
  WITH CHECK (COALESCE(current_setting('app.company_removal', true), '') <> 'on');

-- ── Kolejka faktur do pobrania z Core ──────────────────────────────────────────────────────────────
-- Tylko identyfikatory i daty, dlatego bez RLS, jak "processed_events" i "person_removal_files"
CREATE TABLE "public"."monorise_invoice_imports" (
    "invoice_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "monorise_invoice_imports_pkey" PRIMARY KEY ("invoice_id")
);

CREATE INDEX "monorise_invoice_imports_next_attempt_at_idx" ON "public"."monorise_invoice_imports"("next_attempt_at");
CREATE INDEX "monorise_invoice_imports_organization_id_idx" ON "public"."monorise_invoice_imports"("organization_id");

REVOKE ALL ON "public"."monorise_invoice_imports" FROM fynra_finance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."monorise_invoice_imports" TO fynra_finance_app;
