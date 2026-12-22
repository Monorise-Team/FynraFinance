-- K-22 (ADR-0121): lista firm, które mają dokumenty. Tylko identyfikatory, bez danych firmowych i bez RLS; przeliczenie
-- zużycia miejsca raz na dobę bierze z niej firmy, a sumę plików każdej z nich liczy pod jej RLS.
CREATE TABLE "public"."document_organizations" (
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_organizations_pkey" PRIMARY KEY ("organization_id")
);

REVOKE ALL ON "public"."document_organizations" FROM fynra_finance_app;
GRANT SELECT, INSERT, DELETE ON "public"."document_organizations" TO fynra_finance_app;

-- Uzupełnienie z istniejących dokumentów. Migrację uruchamia właściciel tabel, a obie tabele mają FORCE RLS,
-- więc na czas odczytu wyłączamy je i przywracamy w tej samej transakcji.
ALTER TABLE "public"."expense_documents" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "public"."income_documents" NO FORCE ROW LEVEL SECURITY;

INSERT INTO "public"."document_organizations" ("organization_id")
SELECT "organization_id" FROM "public"."expense_documents"
UNION
SELECT "organization_id" FROM "public"."income_documents"
ON CONFLICT ("organization_id") DO NOTHING;

ALTER TABLE "public"."expense_documents" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public"."income_documents" FORCE ROW LEVEL SECURITY;
