import { afterAll, describe, expect, it } from "vitest";
import {
  createDb,
  DEFAULT_EXPENSE_CATEGORIES,
  ensureDefaultExpenseCategories,
  uuidv7,
  withUser,
  type Actor,
} from "../src/index.js";

// Etap 1a: RLS i ograniczenia tabel wydatków dla roli aplikacji fynra_finance_app.
const url =
  process.env.FYNRAFINANCE_TEST_APP_DATABASE_URL ??
  "postgresql://fynra_finance_app:fynra_finance_app@localhost:5438/fynra_finance_test";
const db = createDb(url);

const acme = uuidv7();
const globex = uuidv7();
const jan: Actor = { organizationId: acme, accountId: uuidv7() };
const anna: Actor = { organizationId: acme, accountId: uuidv7() };
const celina: Actor = { organizationId: globex, accountId: uuidv7() };
const krakow = uuidv7();

afterAll(async () => {
  for (const actor of [jan, anna, celina]) {
    await withUser(db, actor, async (tx) => {
      await tx.$executeRaw`DELETE FROM expenses WHERE account_id = ${actor.accountId}::uuid AND status = 'DRAFT'`;
    });
  }
  await db.$disconnect();
});

/** Szkic Jana: folia stretch za 615 zł brutto (500 zł netto, VAT 23%). */
async function createDraft(actor: Actor, categoryId: string): Promise<string> {
  const id = uuidv7();
  await withUser(db, actor, (tx) =>
    tx.expense.create({
      data: {
        id,
        organizationId: actor.organizationId,
        accountId: actor.accountId,
        unitId: krakow,
        categoryId,
        merchantName: "Hurtownia Folia",
        documentDate: new Date("2026-12-07"),
        lines: {
          create: {
            id: uuidv7(),
            position: 1,
            netAmount: 50000n,
            vatRate: "RATE_23",
            vatAmount: 11500n,
            grossAmount: 61500n,
            netAmountPln: 50000n,
            vatAmountPln: 11500n,
            grossAmountPln: 61500n,
          },
        },
      },
    }),
  );
  return id;
}

describe("wydatki: RLS i ograniczenia (etap 1a)", () => {
  it("gotowa lista kategorii trafia do firmy raz, a wydatki i kategorie są widoczne tylko w tej firmie", async () => {
    expect(await withUser(db, jan, (tx) => ensureDefaultExpenseCategories(tx, acme))).toBe(
      DEFAULT_EXPENSE_CATEGORIES.length,
    );
    expect(await withUser(db, anna, (tx) => ensureDefaultExpenseCategories(tx, acme))).toBe(0);
    const category = await withUser(db, jan, (tx) =>
      tx.expenseCategory.findFirstOrThrow({ where: { name: "Materiały magazynowe" } }),
    );

    const expenseId = await createDraft(jan, category.id);
    const line = await withUser(db, anna, (tx) => tx.expenseLine.findFirstOrThrow({ where: { expenseId } }));
    expect(line.grossAmount).toBe(61500n);

    expect(await withUser(db, celina, (tx) => tx.expense.findMany({ where: { id: expenseId } }))).toEqual([]);
    expect(await withUser(db, celina, (tx) => tx.expenseCategory.count())).toBe(0);
    expect(await db.expense.findMany({ where: { id: expenseId } })).toEqual([]);

    // Kategoria innej firmy nie pasuje do złożonego klucza obcego, nawet gdy zna się jej identyfikator
    await expect(withUser(db, celina, (tx) => createDraftInOrg(tx, celina, category.id))).rejects.toThrow();
  });

  it("wydatek tworzy tylko jego autor, a usunąć można tylko własny szkic", async () => {
    const categoryId = await withUser(db, jan, async (tx) => (await tx.expenseCategory.findFirstOrThrow()).id);

    // Anna nie może założyć wydatku w imieniu Jana
    await expect(
      withUser(db, anna, (tx) =>
        tx.expense.create({ data: { id: uuidv7(), organizationId: acme, accountId: jan.accountId } }),
      ),
    ).rejects.toThrow();

    const expenseId = await createDraft(jan, categoryId);
    expect(await withUser(db, anna, (tx) => tx.expense.deleteMany({ where: { id: expenseId } }))).toEqual({ count: 0 });

    await withUser(db, jan, (tx) =>
      tx.expense.update({ where: { id: expenseId }, data: { status: "SUBMITTED", submittedAt: new Date() } }),
    );
    expect(await withUser(db, jan, (tx) => tx.expense.deleteMany({ where: { id: expenseId } }))).toEqual({ count: 0 });

    // Wycofany do szkicu Jan usuwa; pozycje znikają razem z wydatkiem
    await withUser(db, jan, (tx) =>
      tx.expense.update({ where: { id: expenseId }, data: { status: "DRAFT", submittedAt: null } }),
    );
    expect(await withUser(db, jan, (tx) => tx.expense.deleteMany({ where: { id: expenseId } }))).toEqual({ count: 1 });
    expect(await withUser(db, jan, (tx) => tx.expenseLine.count({ where: { expenseId } }))).toBe(0);
  });

  it("baza pilnuje akceptacji, kwot, kursu i klucza dokumentu", async () => {
    const categoryId = await withUser(db, jan, async (tx) => (await tx.expenseCategory.findFirstOrThrow()).id);
    const expenseId = await createDraft(jan, categoryId);
    const submitted = { status: "SUBMITTED" as const, submittedAt: new Date() };
    await withUser(db, jan, (tx) => tx.expense.update({ where: { id: expenseId }, data: submitted }));

    // Jan nie akceptuje własnego wydatku, Anna tak
    const decision = { status: "APPROVED" as const, decidedAt: new Date() };
    await expect(
      withUser(db, jan, (tx) =>
        tx.expense.update({ where: { id: expenseId }, data: { ...decision, decidedByAccountId: jan.accountId } }),
      ),
    ).rejects.toThrow();
    await withUser(db, anna, (tx) =>
      tx.expense.update({ where: { id: expenseId }, data: { ...decision, decidedByAccountId: anna.accountId } }),
    );

    // Brutto różne od netto + VAT i VAT przy stawce zwolnionej nie przechodzą
    const badLine = { id: uuidv7(), organizationId: acme, expenseId, position: 2, netAmount: 100n };
    await expect(
      withUser(db, jan, (tx) =>
        tx.expenseLine.create({ data: { ...badLine, vatRate: "RATE_23", vatAmount: 23n, grossAmount: 124n } }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, jan, (tx) =>
        tx.expenseLine.create({ data: { ...badLine, vatRate: "EXEMPT", vatAmount: 8n, grossAmount: 108n } }),
      ),
    ).rejects.toThrow();

    // Kurs tylko dla waluty obcej i w całości
    await expect(
      withUser(db, anna, (tx) =>
        tx.expense.update({
          where: { id: expenseId },
          data: { exchangeRate: "4.2954", exchangeRateDate: new Date("2026-12-04"), exchangeRateSource: "MANUAL" },
        }),
      ),
    ).rejects.toThrow();

    // Klucz obiektu dokumentu musi wskazywać ten wydatek w tej firmie
    const documentId = uuidv7();
    const document = {
      id: documentId,
      organizationId: acme,
      expenseId,
      fileName: "faktura.pdf",
      contentType: "application/pdf",
      sizeBytes: 1024,
      sha256: "a".repeat(64),
      uploadedByAccountId: jan.accountId,
    };
    await expect(
      withUser(db, jan, (tx) =>
        tx.expenseDocument.create({
          data: { ...document, storageKey: `expenses/${globex}/${expenseId}/${documentId}` },
        }),
      ),
    ).rejects.toThrow();
    await withUser(db, jan, (tx) =>
      tx.expenseDocument.create({ data: { ...document, storageKey: `expenses/${acme}/${expenseId}/${documentId}` } }),
    );

    // Kursy NBP są wspólne i dostępne bez firmy
    await db.exchangeRate.createMany({
      data: { currency: "EUR", effectiveDate: new Date("2026-12-04"), rate: "4.2954", tableNumber: "236/A/NBP/2026" },
      skipDuplicates: true,
    });
    expect((await db.exchangeRate.findFirstOrThrow({ where: { currency: "EUR" } })).rate.toString()).toBe("4.2954");
  });
});

function createDraftInOrg(tx: Parameters<Parameters<typeof withUser>[2]>[0], actor: Actor, categoryId: string) {
  return tx.expense.create({
    data: { id: uuidv7(), organizationId: actor.organizationId, accountId: actor.accountId, categoryId },
  });
}
