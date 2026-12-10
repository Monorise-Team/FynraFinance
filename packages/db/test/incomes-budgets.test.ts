import { afterAll, describe, expect, it } from "vitest";
import {
  createDb,
  DEFAULT_INCOME_CATEGORIES,
  ensureDefaultExpenseCategories,
  ensureDefaultIncomeCategories,
  uuidv7,
  withUser,
  type Actor,
} from "../src/index.js";

// Etap 2a: RLS i ograniczenia przychodów, budżetów, ostrzeżeń i skrzynki dla roli aplikacji fynra_finance_app.
const url =
  process.env.FYNRAFINANCE_TEST_APP_DATABASE_URL ??
  "postgresql://fynra_finance_app:fynra_finance_app@localhost:5438/fynra_finance_test";
const db = createDb(url);

const acme = uuidv7();
const globex = uuidv7();
const anna: Actor = { organizationId: acme, accountId: uuidv7() };
const ewa: Actor = { organizationId: acme, accountId: uuidv7() };
const celina: Actor = { organizationId: globex, accountId: uuidv7() };
const krakow = uuidv7();

afterAll(async () => {
  for (const actor of [ewa, celina]) {
    await withUser(db, actor, async (tx) => {
      await tx.$executeRaw`DELETE FROM budgets`;
      await tx.$executeRaw`DELETE FROM incomes`;
    });
  }
  await db.$disconnect();
});

/** Faktura sprzedaży Ewy dla Beta sp. z o.o.: 10 000 zł netto, VAT 23%. */
async function createIncome(actor: Actor, overrides: { createdBy?: string } = {}): Promise<string> {
  const id = uuidv7();
  await withUser(db, actor, async (tx) => {
    await ensureDefaultIncomeCategories(tx, actor.organizationId);
    const category = await tx.incomeCategory.findFirstOrThrow({ where: { name: "Sprzedaż usług" } });
    await tx.income.create({
      data: {
        id,
        organizationId: actor.organizationId,
        unitId: krakow,
        categoryId: category.id,
        customerName: "Beta sp. z o.o.",
        documentNumber: "FV/12/2026",
        documentDate: new Date("2026-12-09"),
        createdByAccountId: overrides.createdBy ?? actor.accountId,
        updatedByAccountId: actor.accountId,
        lines: {
          create: {
            id: uuidv7(),
            position: 1,
            netAmount: 1_000_000n,
            vatRate: "RATE_23",
            vatAmount: 230_000n,
            grossAmount: 1_230_000n,
            netAmountPln: 1_000_000n,
            vatAmountPln: 230_000n,
            grossAmountPln: 1_230_000n,
          },
        },
      },
    });
  });
  return id;
}

/** Budżet Oddziału Kraków (12 000 zł netto) na I kwartał 2027, z kategorią albo na całą jednostkę. */
async function createBudget(
  actor: Actor,
  data: { categoryId?: string | null; periodStart?: string; period?: "MONTH" | "QUARTER" | "YEAR" } = {},
) {
  const id = uuidv7();
  await withUser(db, actor, (tx) =>
    tx.budget.create({
      data: {
        id,
        organizationId: actor.organizationId,
        unitId: krakow,
        categoryId: data.categoryId ?? null,
        period: data.period ?? "QUARTER",
        periodStart: new Date(data.periodStart ?? "2027-01-01"),
        amount: 1_200_000n,
        createdByAccountId: actor.accountId,
        updatedByAccountId: actor.accountId,
      },
    }),
  );
  return id;
}

describe("przychody", () => {
  it("dodaje gotową listę kategorii raz i oddziela przychody firm", async () => {
    const incomeId = await createIncome(ewa);
    const categories = await withUser(db, ewa, async (tx) => {
      await ensureDefaultIncomeCategories(tx, acme);
      return tx.incomeCategory.findMany({ orderBy: { position: "asc" } });
    });
    expect(categories.map((category) => category.name)).toEqual(DEFAULT_INCOME_CATEGORIES);

    const fromGlobex = await withUser(db, celina, (tx) => tx.income.findUnique({ where: { id: incomeId } }));
    expect(fromGlobex).toBeNull();
  });

  it("nie pozwala dodać przychodu w imieniu innej osoby", async () => {
    await expect(createIncome(ewa, { createdBy: anna.accountId })).rejects.toThrow(/row-level security/);
  });
});

describe("budżety i ostrzeżenia", () => {
  it("pozwala na jeden budżet na jednostkę, kategorię i okres, także bez kategorii", async () => {
    await createBudget(ewa);
    await expect(createBudget(ewa)).rejects.toThrow(/Unique constraint/);

    const categoryId = await withUser(db, ewa, async (tx) => {
      await ensureDefaultExpenseCategories(tx, acme);
      return (await tx.expenseCategory.findFirstOrThrow({ where: { name: "Materiały magazynowe" } })).id;
    });
    await createBudget(ewa, { categoryId });
    await expect(createBudget(ewa, { categoryId })).rejects.toThrow(/Unique constraint/);
  });

  it("wymaga początku kwartału albo roku zgodnego z okresem", async () => {
    await expect(createBudget(ewa, { periodStart: "2027-02-01" })).rejects.toThrow(/budgets_period_start_check/);
    await expect(createBudget(ewa, { period: "YEAR", periodStart: "2027-04-01" })).rejects.toThrow(
      /budgets_period_start_check/,
    );
    await createBudget(ewa, { period: "MONTH", periodStart: "2027-02-01" });
  });

  it("trzyma jedno aktywne ostrzeżenie na próg i tylko po osiągnięciu progu", async () => {
    const budgetId = await createBudget(ewa, { period: "YEAR", periodStart: "2027-01-01" });
    const alert = (spentAmount: bigint) =>
      withUser(db, anna, (tx) =>
        tx.budgetAlert.create({
          data: { id: uuidv7(), organizationId: acme, budgetId, threshold: 80, spentAmount, budgetAmount: 1_200_000n },
        }),
      );

    // 9 000 zł z 12 000 zł to 75%: za mało na ostrzeżenie przy 80%
    await expect(alert(900_000n)).rejects.toThrow(/budget_alerts_amounts_check/);
    const first = await alert(984_000n);
    await expect(alert(990_000n)).rejects.toThrow(/Unique constraint/);

    // Po podniesieniu budżetu ostrzeżenie wygasa i przy kolejnym przekroczeniu może powstać nowe
    await withUser(db, ewa, (tx) =>
      tx.budgetAlert.update({ where: { id: first.id }, data: { clearedAt: new Date() } }),
    );
    await alert(1_000_000n);
  });
});

describe("skrzynka", () => {
  it("pokazuje i pozwala oznaczyć wpis tylko adresatowi", async () => {
    const budgetId = await createBudget(ewa, { period: "MONTH", periodStart: "2027-03-01" });
    const alertId = uuidv7();
    // Anna akceptuje wydatek, a serwer dodaje ostrzeżenie dla Ewy (bez RETURNING, więc createMany)
    await withUser(db, anna, async (tx) => {
      await tx.budgetAlert.create({
        data: {
          id: alertId,
          organizationId: acme,
          budgetId,
          threshold: 80,
          spentAmount: 984_000n,
          budgetAmount: 1_200_000n,
        },
      });
      await tx.inboxItem.createMany({
        data: [
          {
            id: uuidv7(),
            organizationId: acme,
            recipientAccountId: ewa.accountId,
            kind: "BUDGET_THRESHOLD",
            budgetAlertId: alertId,
          },
        ],
      });
    });

    const seenByAnna = await withUser(db, anna, (tx) => tx.inboxItem.findMany({ where: { budgetAlertId: alertId } }));
    expect(seenByAnna).toEqual([]);
    const changedByAnna = await withUser(db, anna, (tx) =>
      tx.inboxItem.updateMany({ where: { budgetAlertId: alertId }, data: { readAt: new Date() } }),
    );
    expect(changedByAnna.count).toBe(0);

    const changedByEwa = await withUser(db, ewa, (tx) =>
      tx.inboxItem.updateMany({ where: { budgetAlertId: alertId }, data: { readAt: new Date() } }),
    );
    expect(changedByEwa.count).toBe(1);
  });
});
