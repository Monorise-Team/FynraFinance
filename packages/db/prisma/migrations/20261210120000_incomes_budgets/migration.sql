-- Etap 2a FynraFinance (ADR-0111): przychody z pozycjami VAT i dokumentami, budżety jednostek, ostrzeżenia
-- przy 80% i 100% budżetu oraz skrzynka FynraFinance.
-- Kwoty w najmniejszej jednostce waluty (grosze) jako BIGINT, poniżej 2^53, żeby serwer bezpiecznie zamieniał je na number.
-- Budżety są zawsze w złotych netto; wykonanie liczy serwer z wydatków (etap 2c), więc nie ma go w tabelach.

-- CreateEnum
CREATE TYPE "public"."BudgetPeriod" AS ENUM ('MONTH', 'QUARTER', 'YEAR');
CREATE TYPE "public"."InboxItemKind" AS ENUM ('BUDGET_THRESHOLD');

-- CreateTable
CREATE TABLE "public"."income_categories" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "income_categories_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "income_categories_name_check" CHECK (char_length("name") BETWEEN 1 AND 80 AND btrim("name") = "name"),
    CONSTRAINT "income_categories_position_check" CHECK ("position" BETWEEN 0 AND 10000)
);

CREATE TABLE "public"."incomes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "customer_name" TEXT NOT NULL,
    "customer_tax_id" TEXT,
    "document_number" TEXT,
    "document_date" DATE NOT NULL,
    "description" TEXT,
    "currency" CHAR(3) NOT NULL DEFAULT 'PLN',
    "exchange_rate" DECIMAL(14,8),
    "exchange_rate_date" DATE,
    "exchange_rate_table" TEXT,
    "exchange_rate_source" "public"."ExchangeRateSource",
    "created_by_account_id" UUID NOT NULL,
    "updated_by_account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "incomes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "incomes_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "incomes_customer_name_check" CHECK (char_length("customer_name") BETWEEN 1 AND 200 AND btrim("customer_name") <> ''),
    CONSTRAINT "incomes_customer_tax_id_check" CHECK ("customer_tax_id" IS NULL OR "customer_tax_id" ~ '^[A-Z0-9]{2,20}$'),
    CONSTRAINT "incomes_document_number_check" CHECK ("document_number" IS NULL OR char_length("document_number") BETWEEN 1 AND 100),
    CONSTRAINT "incomes_description_check" CHECK ("description" IS NULL OR char_length("description") <= 1000),
    -- Kurs tylko dla waluty obcej, w całości: wartość, dzień i źródło (dla NBP także numer tabeli), jak w wydatkach
    CONSTRAINT "incomes_exchange_rate_check" CHECK (
        ("exchange_rate" IS NULL AND "exchange_rate_date" IS NULL AND "exchange_rate_table" IS NULL AND "exchange_rate_source" IS NULL)
        OR (
            "currency" <> 'PLN' AND "exchange_rate" > 0 AND "exchange_rate_date" IS NOT NULL AND "exchange_rate_source" IS NOT NULL
            AND ("exchange_rate_source" = 'MANUAL' OR "exchange_rate_table" IS NOT NULL)
            AND ("exchange_rate_table" IS NULL OR char_length("exchange_rate_table") BETWEEN 1 AND 32)
        )
    )
);

CREATE TABLE "public"."income_lines" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "income_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "description" TEXT,
    "net_amount" BIGINT NOT NULL,
    "vat_rate" "public"."VatRate" NOT NULL,
    "vat_amount" BIGINT NOT NULL,
    "gross_amount" BIGINT NOT NULL,
    "net_amount_pln" BIGINT,
    "vat_amount_pln" BIGINT,
    "gross_amount_pln" BIGINT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "income_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "income_lines_position_check" CHECK ("position" BETWEEN 1 AND 100),
    CONSTRAINT "income_lines_description_check" CHECK ("description" IS NULL OR char_length("description") BETWEEN 1 AND 200),
    -- Brutto = netto + VAT, brutto dodatnie i poniżej 10^14 groszy (bezpiecznie dla number w JavaScript)
    CONSTRAINT "income_lines_amounts_check" CHECK (
        "net_amount" >= 0 AND "vat_amount" >= 0 AND "gross_amount" > 0
        AND "gross_amount" = "net_amount" + "vat_amount" AND "gross_amount" < 100000000000000
    ),
    -- Bez VAT przy 0%, zwolnieniu, braku opodatkowania i odwrotnym obciążeniu
    CONSTRAINT "income_lines_vat_rate_check" CHECK ("vat_rate" IN ('RATE_23', 'RATE_8', 'RATE_5') OR "vat_amount" = 0),
    -- Kwoty w złotych wszystkie albo żadna, z tą samą zasadą sumy
    CONSTRAINT "income_lines_pln_amounts_check" CHECK (
        ("net_amount_pln" IS NULL AND "vat_amount_pln" IS NULL AND "gross_amount_pln" IS NULL)
        OR (
            "net_amount_pln" >= 0 AND "vat_amount_pln" >= 0 AND "gross_amount_pln" > 0
            AND "gross_amount_pln" = "net_amount_pln" + "vat_amount_pln" AND "gross_amount_pln" < 100000000000000
        )
    )
);

CREATE TABLE "public"."income_documents" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "income_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "uploaded_by_account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "income_documents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "income_documents_file_name_check" CHECK (char_length("file_name") BETWEEN 1 AND 255),
    -- Zdjęcie albo PDF dokumentu
    CONSTRAINT "income_documents_content_type_check" CHECK (
        "content_type" IN ('image/png', 'image/jpeg', 'image/webp', 'image/heic', 'application/pdf')
    ),
    -- Do 25 MB na plik
    CONSTRAINT "income_documents_size_check" CHECK ("size_bytes" BETWEEN 1 AND 26214400),
    CONSTRAINT "income_documents_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
    -- Klucz obiektu wynika z wiersza: plik nie może wskazywać obiektu innego przychodu ani firmy we wspólnym zasobniku
    CONSTRAINT "income_documents_storage_key_check" CHECK (
        "storage_key" = 'incomes/' || "organization_id"::text || '/' || "income_id"::text || '/' || "id"::text
    )
);

CREATE TABLE "public"."budgets" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "category_id" UUID,
    "period" "public"."BudgetPeriod" NOT NULL,
    "period_start" DATE NOT NULL,
    "amount" BIGINT NOT NULL,
    "note" TEXT,
    "created_by_account_id" UUID NOT NULL,
    "updated_by_account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "budgets_pkey" PRIMARY KEY ("id"),
    -- Kwota w groszach netto, dodatnia i poniżej 10^14 groszy
    CONSTRAINT "budgets_amount_check" CHECK ("amount" > 0 AND "amount" < 100000000000000),
    CONSTRAINT "budgets_note_check" CHECK ("note" IS NULL OR char_length("note") BETWEEN 1 AND 500),
    -- Okres zaczyna się pierwszego dnia miesiąca, kwartału (styczeń, kwiecień, lipiec, październik) albo roku
    CONSTRAINT "budgets_period_start_check" CHECK (
        EXTRACT(DAY FROM "period_start") = 1
        AND EXTRACT(YEAR FROM "period_start") BETWEEN 2000 AND 2100
        AND (
            "period" = 'MONTH'
            OR ("period" = 'QUARTER' AND EXTRACT(MONTH FROM "period_start") IN (1, 4, 7, 10))
            OR ("period" = 'YEAR' AND EXTRACT(MONTH FROM "period_start") = 1)
        )
    )
);

CREATE TABLE "public"."budget_alerts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "budget_id" UUID NOT NULL,
    "threshold" SMALLINT NOT NULL,
    "spent_amount" BIGINT NOT NULL,
    "budget_amount" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cleared_at" TIMESTAMPTZ(3),

    CONSTRAINT "budget_alerts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "budget_alerts_threshold_check" CHECK ("threshold" IN (80, 100)),
    -- Ostrzeżenie zapisuje wykonanie i kwotę budżetu z chwili przekroczenia progu; próg musi być osiągnięty
    CONSTRAINT "budget_alerts_amounts_check" CHECK (
        "spent_amount" >= 0 AND "spent_amount" < 100000000000000
        AND "budget_amount" > 0 AND "budget_amount" < 100000000000000
        AND "spent_amount" * 100 >= "budget_amount" * "threshold"
    )
);

CREATE TABLE "public"."inbox_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "recipient_account_id" UUID NOT NULL,
    "kind" "public"."InboxItemKind" NOT NULL,
    "budget_alert_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(3),
    "archived_at" TIMESTAMPTZ(3),

    CONSTRAINT "inbox_items_pkey" PRIMARY KEY ("id"),
    -- Wpis o budżecie zawsze wskazuje ostrzeżenie; kolejne rodzaje (np. wydatki do akceptacji) dodadzą swoje powiązania
    CONSTRAINT "inbox_items_budget_alert_check" CHECK ("kind" <> 'BUDGET_THRESHOLD' OR "budget_alert_id" IS NOT NULL)
);

-- CreateIndex
CREATE UNIQUE INDEX "income_categories_organization_id_id_key" ON "public"."income_categories"("organization_id", "id");
CREATE INDEX "income_categories_organization_id_position_idx" ON "public"."income_categories"("organization_id", "position");
-- Nazwa kategorii unikalna w firmie bez względu na wielkość liter (gotowa lista dodawana bez duplikatów)
CREATE UNIQUE INDEX "income_categories_organization_id_name_key" ON "public"."income_categories"("organization_id", lower("name"));

CREATE UNIQUE INDEX "incomes_organization_id_id_key" ON "public"."incomes"("organization_id", "id");
CREATE INDEX "incomes_organization_id_document_date_id_idx" ON "public"."incomes"("organization_id", "document_date", "id");
CREATE INDEX "incomes_organization_id_unit_id_document_date_idx" ON "public"."incomes"("organization_id", "unit_id", "document_date");
CREATE INDEX "incomes_organization_id_category_id_idx" ON "public"."incomes"("organization_id", "category_id");

CREATE UNIQUE INDEX "income_lines_organization_id_id_key" ON "public"."income_lines"("organization_id", "id");
CREATE UNIQUE INDEX "income_lines_organization_id_income_id_position_key" ON "public"."income_lines"("organization_id", "income_id", "position");

CREATE UNIQUE INDEX "income_documents_storage_key_key" ON "public"."income_documents"("storage_key");
CREATE UNIQUE INDEX "income_documents_organization_id_id_key" ON "public"."income_documents"("organization_id", "id");
CREATE INDEX "income_documents_organization_id_income_id_created_at_id_idx" ON "public"."income_documents"("organization_id", "income_id", "created_at", "id");

CREATE UNIQUE INDEX "budgets_organization_id_id_key" ON "public"."budgets"("organization_id", "id");
CREATE INDEX "budgets_organization_id_period_start_unit_id_idx" ON "public"."budgets"("organization_id", "period_start", "unit_id");
CREATE INDEX "budgets_organization_id_category_id_idx" ON "public"."budgets"("organization_id", "category_id");
-- Jeden budżet na jednostkę, kategorię i okres; budżet bez kategorii (cała jednostka) też tylko jeden
CREATE UNIQUE INDEX "budgets_organization_id_unit_id_category_id_period_key" ON "public"."budgets"(
    "organization_id", "unit_id", "category_id", "period", "period_start"
) NULLS NOT DISTINCT;

CREATE UNIQUE INDEX "budget_alerts_organization_id_id_key" ON "public"."budget_alerts"("organization_id", "id");
CREATE INDEX "budget_alerts_organization_id_budget_id_created_at_id_idx" ON "public"."budget_alerts"("organization_id", "budget_id", "created_at", "id");
-- Jedno aktywne ostrzeżenie na budżet i próg; po podniesieniu kwoty budżetu serwer je wygasza (cleared_at),
-- a historia zostaje, więc po ponownym przekroczeniu progu może powstać kolejne
CREATE UNIQUE INDEX "budget_alerts_active_threshold_key" ON "public"."budget_alerts"("organization_id", "budget_id", "threshold")
    WHERE "cleared_at" IS NULL;

CREATE UNIQUE INDEX "inbox_items_organization_id_id_key" ON "public"."inbox_items"("organization_id", "id");
CREATE INDEX "inbox_items_organization_id_recipient_account_id_created_at_idx" ON "public"."inbox_items"("organization_id", "recipient_account_id", "created_at", "id");
CREATE INDEX "inbox_items_organization_id_budget_alert_id_idx" ON "public"."inbox_items"("organization_id", "budget_alert_id");
CREATE UNIQUE INDEX "inbox_items_organization_id_recipient_account_id_budget_ale_key" ON "public"."inbox_items"("organization_id", "recipient_account_id", "budget_alert_id");

-- AddForeignKey (złożone klucze obce wiążą wiersze z firmą, bo sprawdzanie FK omija RLS)
ALTER TABLE "public"."incomes" ADD CONSTRAINT "incomes_organization_id_category_id_fkey"
    FOREIGN KEY ("organization_id", "category_id") REFERENCES "public"."income_categories"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "public"."income_lines" ADD CONSTRAINT "income_lines_organization_id_income_id_fkey"
    FOREIGN KEY ("organization_id", "income_id") REFERENCES "public"."incomes"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."income_documents" ADD CONSTRAINT "income_documents_organization_id_income_id_fkey"
    FOREIGN KEY ("organization_id", "income_id") REFERENCES "public"."incomes"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Kategorii kosztów użytej w budżecie nie da się usunąć (jak użytej w wydatku); można ją wyłączyć
ALTER TABLE "public"."budgets" ADD CONSTRAINT "budgets_organization_id_category_id_fkey"
    FOREIGN KEY ("organization_id", "category_id") REFERENCES "public"."expense_categories"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "public"."budget_alerts" ADD CONSTRAINT "budget_alerts_organization_id_budget_id_fkey"
    FOREIGN KEY ("organization_id", "budget_id") REFERENCES "public"."budgets"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."inbox_items" ADD CONSTRAINT "inbox_items_organization_id_budget_alert_id_fkey"
    FOREIGN KEY ("organization_id", "budget_alert_id") REFERENCES "public"."budget_alerts"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Uprawnienia roli aplikacji ─────────────────────────────────────────────────────────────────────
-- Migracja początkowa nadaje domyślnie pełne prawa do nowych tabel; odbieramy je i nadajemy potrzebne.
-- Przychód (z pozycjami i dokumentami) księgowość może poprawić i usunąć. Dokumentu się nie zmienia (najwyżej
-- usuwa i dodaje nowy). Ostrzeżenia są do dopisywania, a zmienić można tylko ich wygaszenie; w skrzynce
-- adresat zmienia tylko przeczytanie i archiwizację. Ostrzeżenia i wpisy skrzynki znikają tylko razem z budżetem.
REVOKE ALL ON "public"."income_categories", "public"."incomes", "public"."income_lines", "public"."income_documents",
    "public"."budgets", "public"."budget_alerts", "public"."inbox_items" FROM fynra_finance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."income_categories" TO fynra_finance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."incomes" TO fynra_finance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."income_lines" TO fynra_finance_app;
GRANT SELECT, INSERT, DELETE ON "public"."income_documents" TO fynra_finance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."budgets" TO fynra_finance_app;
GRANT SELECT, INSERT ON "public"."budget_alerts" TO fynra_finance_app;
GRANT UPDATE ("cleared_at") ON "public"."budget_alerts" TO fynra_finance_app;
GRANT SELECT, INSERT ON "public"."inbox_items" TO fynra_finance_app;
GRANT UPDATE ("read_at", "archived_at") ON "public"."inbox_items" TO fynra_finance_app;

-- ── Separacja firm przez RLS (ADR-0037) ────────────────────────────────────────────────────────────
ALTER TABLE "public"."income_categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."income_categories" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."income_categories"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."incomes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."incomes" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."incomes"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
-- Przychód dodaje i poprawia zawsze zalogowana osoba w swoim imieniu
CREATE POLICY own_income_insert ON "public"."incomes" AS RESTRICTIVE FOR INSERT
    WITH CHECK (
        "created_by_account_id" = "public"."current_account_id"()
        AND "updated_by_account_id" = "public"."current_account_id"()
    );
CREATE POLICY own_income_update ON "public"."incomes" AS RESTRICTIVE FOR UPDATE
    USING (true)
    WITH CHECK ("updated_by_account_id" = "public"."current_account_id"());

ALTER TABLE "public"."income_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."income_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."income_lines"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."income_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."income_documents" FORCE ROW LEVEL SECURITY;
-- Dokument dodaje zawsze zalogowana osoba z jej firmy
CREATE POLICY organization_isolation ON "public"."income_documents"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND "uploaded_by_account_id" = "public"."current_account_id"()
    );

ALTER TABLE "public"."budgets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."budgets" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."budgets"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
-- Budżet ustawia i zmienia zawsze zalogowana osoba w swoim imieniu
CREATE POLICY own_budget_insert ON "public"."budgets" AS RESTRICTIVE FOR INSERT
    WITH CHECK (
        "created_by_account_id" = "public"."current_account_id"()
        AND "updated_by_account_id" = "public"."current_account_id"()
    );
CREATE POLICY own_budget_update ON "public"."budgets" AS RESTRICTIVE FOR UPDATE
    USING (true)
    WITH CHECK ("updated_by_account_id" = "public"."current_account_id"());

ALTER TABLE "public"."budget_alerts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."budget_alerts" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."budget_alerts"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."inbox_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."inbox_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."inbox_items"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
-- Wpisy dla innych osób z firmy dodaje serwer (np. po akceptacji wydatku przez Annę ostrzeżenie dostaje też Ewa),
-- ale czytać i oznaczać można tylko własną skrzynkę. Dlatego wpisy dla innych dodaje się bez RETURNING
-- (createMany), bo RETURNING wymaga prawa odczytu nowego wiersza.
CREATE POLICY own_inbox_select ON "public"."inbox_items" AS RESTRICTIVE FOR SELECT
    USING ("recipient_account_id" = "public"."current_account_id"());
CREATE POLICY own_inbox_update ON "public"."inbox_items" AS RESTRICTIVE FOR UPDATE
    USING ("recipient_account_id" = "public"."current_account_id"())
    WITH CHECK ("recipient_account_id" = "public"."current_account_id"());
