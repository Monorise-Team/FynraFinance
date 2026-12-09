-- Etap 1a FynraFinance (ADR-0111): kategorie, wydatki z pozycjami VAT, dokumenty, historia i pamięć kursów NBP.
-- Kwoty w najmniejszej jednostce waluty (grosze) jako BIGINT, poniżej 2^53, żeby serwer bezpiecznie zamieniał je na number.

-- CreateEnum
CREATE TYPE "public"."ExpenseStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'SETTLED');
CREATE TYPE "public"."VatRate" AS ENUM ('RATE_23', 'RATE_8', 'RATE_5', 'RATE_0', 'EXEMPT', 'NOT_SUBJECT', 'REVERSE_CHARGE');
CREATE TYPE "public"."ExchangeRateSource" AS ENUM ('NBP', 'MANUAL');
CREATE TYPE "public"."ExpenseEventType" AS ENUM ('CREATED', 'SUBMITTED', 'WITHDRAWN', 'APPROVED', 'REJECTED', 'SETTLED', 'RATE_CHANGED');

-- CreateTable
CREATE TABLE "public"."expense_categories" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "expense_categories_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expense_categories_name_check" CHECK (char_length("name") BETWEEN 1 AND 80 AND btrim("name") = "name"),
    CONSTRAINT "expense_categories_position_check" CHECK ("position" BETWEEN 0 AND 10000)
);

CREATE TABLE "public"."expenses" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "employee_id" UUID,
    "unit_id" UUID,
    "category_id" UUID,
    "merchant_name" TEXT,
    "merchant_tax_id" TEXT,
    "document_number" TEXT,
    "document_date" DATE,
    "description" TEXT,
    "currency" CHAR(3) NOT NULL DEFAULT 'PLN',
    "exchange_rate" DECIMAL(14,8),
    "exchange_rate_date" DATE,
    "exchange_rate_table" TEXT,
    "exchange_rate_source" "public"."ExchangeRateSource",
    "status" "public"."ExpenseStatus" NOT NULL DEFAULT 'DRAFT',
    "submitted_at" TIMESTAMPTZ(3),
    "decided_by_account_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "rejection_reason" TEXT,
    "settled_by_account_id" UUID,
    "settled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "expenses_merchant_name_check" CHECK ("merchant_name" IS NULL OR (char_length("merchant_name") BETWEEN 1 AND 200 AND btrim("merchant_name") <> '')),
    CONSTRAINT "expenses_merchant_tax_id_check" CHECK ("merchant_tax_id" IS NULL OR "merchant_tax_id" ~ '^[A-Z0-9]{2,20}$'),
    CONSTRAINT "expenses_document_number_check" CHECK ("document_number" IS NULL OR char_length("document_number") BETWEEN 1 AND 100),
    CONSTRAINT "expenses_description_check" CHECK ("description" IS NULL OR char_length("description") <= 1000),
    CONSTRAINT "expenses_rejection_reason_check" CHECK ("rejection_reason" IS NULL OR char_length("rejection_reason") BETWEEN 1 AND 500),
    -- Kurs tylko dla waluty obcej, w całości: wartość, dzień i źródło (dla NBP także numer tabeli)
    CONSTRAINT "expenses_exchange_rate_check" CHECK (
        ("exchange_rate" IS NULL AND "exchange_rate_date" IS NULL AND "exchange_rate_table" IS NULL AND "exchange_rate_source" IS NULL)
        OR (
            "currency" <> 'PLN' AND "exchange_rate" > 0 AND "exchange_rate_date" IS NOT NULL AND "exchange_rate_source" IS NOT NULL
            AND ("exchange_rate_source" = 'MANUAL' OR "exchange_rate_table" IS NOT NULL)
            AND ("exchange_rate_table" IS NULL OR char_length("exchange_rate_table") BETWEEN 1 AND 32)
        )
    ),
    -- Złożony wydatek jest kompletny: jednostka, kategoria, kontrahent i data dokumentu
    CONSTRAINT "expenses_submitted_complete_check" CHECK (
        "status" = 'DRAFT'
        OR ("unit_id" IS NOT NULL AND "category_id" IS NOT NULL AND "merchant_name" IS NOT NULL AND "document_date" IS NOT NULL)
    ),
    -- Rozliczenie waluty obcej wymaga kursu (kwoty w złotych muszą być znane)
    CONSTRAINT "expenses_settled_rate_check" CHECK ("status" <> 'SETTLED' OR "currency" = 'PLN' OR "exchange_rate" IS NOT NULL),
    -- Każdy stan ma dokładnie swoje znaczniki: kto i kiedy złożył, zdecydował i rozliczył
    CONSTRAINT "expenses_lifecycle_check" CHECK (
        ("status" = 'DRAFT'
            AND "submitted_at" IS NULL AND "decided_by_account_id" IS NULL AND "decided_at" IS NULL
            AND "rejection_reason" IS NULL AND "settled_by_account_id" IS NULL AND "settled_at" IS NULL)
        OR ("status" = 'SUBMITTED'
            AND "submitted_at" IS NOT NULL AND "decided_by_account_id" IS NULL AND "decided_at" IS NULL
            AND "rejection_reason" IS NULL AND "settled_by_account_id" IS NULL AND "settled_at" IS NULL)
        OR ("status" = 'APPROVED'
            AND "submitted_at" IS NOT NULL AND "decided_by_account_id" IS NOT NULL AND "decided_at" IS NOT NULL
            AND "rejection_reason" IS NULL AND "settled_by_account_id" IS NULL AND "settled_at" IS NULL)
        OR ("status" = 'REJECTED'
            AND "submitted_at" IS NOT NULL AND "decided_by_account_id" IS NOT NULL AND "decided_at" IS NOT NULL
            AND "rejection_reason" IS NOT NULL AND "settled_by_account_id" IS NULL AND "settled_at" IS NULL)
        OR ("status" = 'SETTLED'
            AND "submitted_at" IS NOT NULL AND "decided_by_account_id" IS NOT NULL AND "decided_at" IS NOT NULL
            AND "rejection_reason" IS NULL AND "settled_by_account_id" IS NOT NULL AND "settled_at" IS NOT NULL)
    ),
    -- Nikt nie akceptuje własnego wydatku
    CONSTRAINT "expenses_no_self_approval_check" CHECK (
        "status" NOT IN ('APPROVED', 'SETTLED') OR "decided_by_account_id" <> "account_id"
    )
);

CREATE TABLE "public"."expense_lines" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "expense_id" UUID NOT NULL,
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

    CONSTRAINT "expense_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expense_lines_position_check" CHECK ("position" BETWEEN 1 AND 100),
    CONSTRAINT "expense_lines_description_check" CHECK ("description" IS NULL OR char_length("description") BETWEEN 1 AND 200),
    -- Brutto = netto + VAT, brutto dodatnie i poniżej 10^14 groszy (bezpiecznie dla number w JavaScript)
    CONSTRAINT "expense_lines_amounts_check" CHECK (
        "net_amount" >= 0 AND "vat_amount" >= 0 AND "gross_amount" > 0
        AND "gross_amount" = "net_amount" + "vat_amount" AND "gross_amount" < 100000000000000
    ),
    -- Bez VAT przy 0%, zwolnieniu, braku opodatkowania i odwrotnym obciążeniu
    CONSTRAINT "expense_lines_vat_rate_check" CHECK ("vat_rate" IN ('RATE_23', 'RATE_8', 'RATE_5') OR "vat_amount" = 0),
    -- Kwoty w złotych wszystkie albo żadna, z tą samą zasadą sumy
    CONSTRAINT "expense_lines_pln_amounts_check" CHECK (
        ("net_amount_pln" IS NULL AND "vat_amount_pln" IS NULL AND "gross_amount_pln" IS NULL)
        OR (
            "net_amount_pln" >= 0 AND "vat_amount_pln" >= 0 AND "gross_amount_pln" > 0
            AND "gross_amount_pln" = "net_amount_pln" + "vat_amount_pln" AND "gross_amount_pln" < 100000000000000
        )
    )
);

CREATE TABLE "public"."expense_documents" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "expense_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "uploaded_by_account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expense_documents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expense_documents_file_name_check" CHECK (char_length("file_name") BETWEEN 1 AND 255),
    -- Zdjęcie albo PDF dokumentu
    CONSTRAINT "expense_documents_content_type_check" CHECK (
        "content_type" IN ('image/png', 'image/jpeg', 'image/webp', 'image/heic', 'application/pdf')
    ),
    -- Do 25 MB na plik
    CONSTRAINT "expense_documents_size_check" CHECK ("size_bytes" BETWEEN 1 AND 26214400),
    CONSTRAINT "expense_documents_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
    -- Klucz obiektu wynika z wiersza: plik nie może wskazywać obiektu innego wydatku ani firmy we wspólnym zasobniku
    CONSTRAINT "expense_documents_storage_key_check" CHECK (
        "storage_key" = 'expenses/' || "organization_id"::text || '/' || "expense_id"::text || '/' || "id"::text
    )
);

CREATE TABLE "public"."expense_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "expense_id" UUID NOT NULL,
    "actor_account_id" UUID NOT NULL,
    "type" "public"."ExpenseEventType" NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expense_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expense_events_note_check" CHECK ("note" IS NULL OR char_length("note") BETWEEN 1 AND 500)
);

CREATE TABLE "public"."exchange_rates" (
    "currency" CHAR(3) NOT NULL,
    "effective_date" DATE NOT NULL,
    "rate" DECIMAL(14,8) NOT NULL,
    "table_number" TEXT NOT NULL,
    "fetched_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exchange_rates_pkey" PRIMARY KEY ("currency", "effective_date"),
    CONSTRAINT "exchange_rates_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$' AND "currency" <> 'PLN'),
    CONSTRAINT "exchange_rates_rate_check" CHECK ("rate" > 0),
    CONSTRAINT "exchange_rates_table_number_check" CHECK (char_length("table_number") BETWEEN 1 AND 32)
);

-- CreateIndex
CREATE UNIQUE INDEX "expense_categories_organization_id_id_key" ON "public"."expense_categories"("organization_id", "id");
CREATE INDEX "expense_categories_organization_id_position_idx" ON "public"."expense_categories"("organization_id", "position");
-- Nazwa kategorii unikalna w firmie bez względu na wielkość liter (gotowa lista dodawana bez duplikatów)
CREATE UNIQUE INDEX "expense_categories_organization_id_name_key" ON "public"."expense_categories"("organization_id", lower("name"));

CREATE UNIQUE INDEX "expenses_organization_id_id_key" ON "public"."expenses"("organization_id", "id");
CREATE INDEX "expenses_organization_id_account_id_created_at_id_idx" ON "public"."expenses"("organization_id", "account_id", "created_at", "id");
CREATE INDEX "expenses_organization_id_status_document_date_idx" ON "public"."expenses"("organization_id", "status", "document_date");
CREATE INDEX "expenses_organization_id_unit_id_document_date_idx" ON "public"."expenses"("organization_id", "unit_id", "document_date");
CREATE INDEX "expenses_organization_id_category_id_idx" ON "public"."expenses"("organization_id", "category_id");

CREATE UNIQUE INDEX "expense_lines_organization_id_id_key" ON "public"."expense_lines"("organization_id", "id");
CREATE UNIQUE INDEX "expense_lines_organization_id_expense_id_position_key" ON "public"."expense_lines"("organization_id", "expense_id", "position");

CREATE UNIQUE INDEX "expense_documents_storage_key_key" ON "public"."expense_documents"("storage_key");
CREATE UNIQUE INDEX "expense_documents_organization_id_id_key" ON "public"."expense_documents"("organization_id", "id");
CREATE INDEX "expense_documents_organization_id_expense_id_created_at_id_idx" ON "public"."expense_documents"("organization_id", "expense_id", "created_at", "id");

CREATE UNIQUE INDEX "expense_events_organization_id_id_key" ON "public"."expense_events"("organization_id", "id");
CREATE INDEX "expense_events_organization_id_expense_id_created_at_id_idx" ON "public"."expense_events"("organization_id", "expense_id", "created_at", "id");

-- AddForeignKey (złożone klucze obce wiążą wiersze z firmą, bo sprawdzanie FK omija RLS)
ALTER TABLE "public"."expenses" ADD CONSTRAINT "expenses_organization_id_category_id_fkey"
    FOREIGN KEY ("organization_id", "category_id") REFERENCES "public"."expense_categories"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "public"."expense_lines" ADD CONSTRAINT "expense_lines_organization_id_expense_id_fkey"
    FOREIGN KEY ("organization_id", "expense_id") REFERENCES "public"."expenses"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."expense_documents" ADD CONSTRAINT "expense_documents_organization_id_expense_id_fkey"
    FOREIGN KEY ("organization_id", "expense_id") REFERENCES "public"."expenses"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."expense_events" ADD CONSTRAINT "expense_events_organization_id_expense_id_fkey"
    FOREIGN KEY ("organization_id", "expense_id") REFERENCES "public"."expenses"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Uprawnienia roli aplikacji ─────────────────────────────────────────────────────────────────────
-- Migracja początkowa nadaje domyślnie pełne prawa do nowych tabel; odbieramy je i nadajemy potrzebne.
-- Kategorie bez wydatków można usunąć (FK nie pozwoli usunąć używanej). Wydatek usuwa się tylko jako szkic
-- (polityka niżej), a pozycje i dokumenty razem z nim albo osobno. Historia jest tylko do dopisywania,
-- a dokumentu się nie zmienia (najwyżej usuwa i dodaje nowy). Kursy NBP raz zapisane się nie zmieniają.
REVOKE ALL ON "public"."expense_categories", "public"."expenses", "public"."expense_lines",
    "public"."expense_documents", "public"."expense_events", "public"."exchange_rates" FROM fynra_finance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."expense_categories" TO fynra_finance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."expenses" TO fynra_finance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."expense_lines" TO fynra_finance_app;
GRANT SELECT, INSERT, DELETE ON "public"."expense_documents" TO fynra_finance_app;
GRANT SELECT, INSERT ON "public"."expense_events" TO fynra_finance_app;
GRANT SELECT, INSERT ON "public"."exchange_rates" TO fynra_finance_app;

-- ── Separacja firm przez RLS (ADR-0037) ────────────────────────────────────────────────────────────
ALTER TABLE "public"."expense_categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."expense_categories" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."expense_categories"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."expenses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."expenses" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."expenses"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());
-- Wydatek tworzy zawsze jego autor (zalogowana osoba), nigdy ktoś w jego imieniu
CREATE POLICY own_expense_insert ON "public"."expenses" AS RESTRICTIVE FOR INSERT
    WITH CHECK ("account_id" = "public"."current_account_id"());
-- Usunąć można tylko własny szkic; złożony wydatek zostaje w historii firmy
CREATE POLICY own_draft_delete ON "public"."expenses" AS RESTRICTIVE FOR DELETE
    USING ("status" = 'DRAFT' AND "account_id" = "public"."current_account_id"());

ALTER TABLE "public"."expense_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."expense_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON "public"."expense_lines"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK ("organization_id" = "public"."current_organization_id"());

ALTER TABLE "public"."expense_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."expense_documents" FORCE ROW LEVEL SECURITY;
-- Dokument dodaje zawsze zalogowana osoba z jej firmy
CREATE POLICY organization_isolation ON "public"."expense_documents"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND "uploaded_by_account_id" = "public"."current_account_id"()
    );

ALTER TABLE "public"."expense_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."expense_events" FORCE ROW LEVEL SECURITY;
-- Wpis zawsze w imieniu zalogowanej osoby z jej firmy
CREATE POLICY organization_isolation ON "public"."expense_events"
    USING ("organization_id" = "public"."current_organization_id"())
    WITH CHECK (
        "organization_id" = "public"."current_organization_id"()
        AND "actor_account_id" = "public"."current_account_id"()
    );

-- exchange_rates zawiera tylko publiczne kursy NBP (bez danych osób i firm), więc jest bez RLS.
