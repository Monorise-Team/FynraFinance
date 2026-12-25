import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDb,
  ensureDefaultExpenseCategories,
  uuidv7,
  withOrganizationSystem,
  withUser,
  type Actor,
  type Prisma,
  type Tx,
} from "../src/index.js";

// Faktury za Monorise jako wydatki (K-20, ADR-0127): wydatek bez autora i kwotę ujemną tworzy tylko serwer.
const url =
  process.env.FYNRAFINANCE_TEST_APP_DATABASE_URL ??
  "postgresql://fynra_finance_app:fynra_finance_app@localhost:5438/fynra_finance_test";
const db = createDb(url);

const acme = uuidv7();
const globex = uuidv7();
const ewa: Actor = { organizationId: acme, accountId: uuidv7() };
const jan: Actor = { organizationId: acme, accountId: uuidv7() };
const celina: Actor = { organizationId: globex, accountId: uuidv7() };
const biuro = uuidv7();
let categoryId = "";

beforeAll(async () => {
  categoryId = await withUser(db, ewa, async (tx) => {
    await ensureDefaultExpenseCategories(tx, acme);
    return (await tx.expenseCategory.findFirstOrThrow()).id;
  });
});

afterAll(() => db.$disconnect());

let nextNumber = 0;
function ksefNumber(): string {
  nextNumber += 1;
  return `1111111111-20261225-${uuidv7().replaceAll("-", "").slice(-8).toUpperCase()}${String(nextNumber).padStart(4, "0")}-A1`;
}

function invoiceData(
  net: number,
  vat: number,
  options: { correction?: boolean; ksefNumber?: string } = {},
): Prisma.ExpenseUncheckedCreateInput {
  return {
    id: uuidv7(),
    organizationId: acme,
    source: "MONORISE",
    monoriseInvoiceId: uuidv7(),
    ksefNumber: options.ksefNumber ?? ksefNumber(),
    correction: options.correction ?? false,
    correctedInvoiceIds: options.correction ? [uuidv7()] : [],
    merchantName: "Monorise (przykład)",
    merchantTaxId: "1111111111",
    documentNumber: "FV/12/2026/001",
    documentDate: new Date("2026-12-25"),
    lines: {
      create: {
        id: uuidv7(),
        position: 1,
        netAmount: BigInt(net),
        vatRate: "RATE_23",
        vatAmount: BigInt(vat),
        grossAmount: BigInt(net + vat),
        netAmountPln: BigInt(net),
        vatAmountPln: BigInt(vat),
        grossAmountPln: BigInt(net + vat),
      },
    },
  };
}

const system = <T>(fn: (tx: Tx) => Promise<T>) => withOrganizationSystem(db, acme, fn);

describe("faktury za Monorise: wyjątki tylko dla serwera", () => {
  it("serwer dodaje fakturę z PDF i ujemną korektę, a inna firma ich nie widzi", async () => {
    const invoice = await system((tx) => tx.expense.create({ data: invoiceData(100_000, 23_000) }));
    expect(invoice).toMatchObject({ source: "MONORISE", accountId: null, status: "DRAFT" });
    const documentId = uuidv7();
    await system(async (tx) => {
      await tx.expenseDocument.create({
        data: {
          id: documentId,
          organizationId: acme,
          expenseId: invoice.id,
          fileName: "Faktura.pdf",
          contentType: "application/pdf",
          sizeBytes: 100,
          sha256: "a".repeat(64),
          storageKey: `expenses/${acme}/${invoice.id}/${documentId}`,
        },
      });
      await tx.expenseEvent.create({
        data: { id: uuidv7(), organizationId: acme, expenseId: invoice.id, type: "CREATED" },
      });
    });
    const correction = await system((tx) =>
      tx.expense.create({ data: invoiceData(-20_000, -4_600, { correction: true }), include: { lines: true } }),
    );
    expect(correction.lines[0]!.grossAmount).toBe(-24_600n);
    expect(await withUser(db, celina, (tx) => tx.expense.count())).toBe(0);
  });

  it("osoba nie doda faktury za Monorise ani kwoty ujemnej, a serwer nie doda wydatku osoby", async () => {
    await expect(withUser(db, ewa, (tx) => tx.expense.create({ data: invoiceData(100, 23) }))).rejects.toThrow();
    // Ta sama próba z podanym autorem i wydatek osoby bez autora
    await expect(
      withUser(db, ewa, (tx) => tx.expense.create({ data: { ...invoiceData(100, 23), accountId: ewa.accountId } })),
    ).rejects.toThrow();
    await expect(system((tx) => tx.expense.create({ data: { id: uuidv7(), organizationId: acme } }))).rejects.toThrow();
    await expect(
      system((tx) => tx.expense.create({ data: { id: uuidv7(), organizationId: acme, accountId: jan.accountId } })),
    ).rejects.toThrow();

    const own = await withUser(db, jan, (tx) =>
      tx.expense.create({ data: { id: uuidv7(), organizationId: acme, accountId: jan.accountId } }),
    );
    const line = { organizationId: acme, expenseId: own.id, vatRate: "RATE_23" as const };
    for (const [position, net, vat] of [
      [1, -100, -23],
      [2, 0, 0],
      [3, 100, -23],
    ] as const) {
      await expect(
        withUser(db, jan, (tx) =>
          tx.expenseLine.create({
            data: {
              ...line,
              id: uuidv7(),
              position,
              netAmount: BigInt(net),
              vatAmount: BigInt(vat),
              grossAmount: BigInt(net + vat),
            },
          }),
        ),
      ).rejects.toThrow();
    }
    // Wydatku osoby nie da się zamienić w fakturę za Monorise
    await expect(
      withUser(db, jan, (tx) =>
        tx.expense.update({
          where: { id: own.id },
          data: { source: "MONORISE", accountId: null, monoriseInvoiceId: uuidv7(), ksefNumber: ksefNumber() },
        }),
      ),
    ).rejects.toThrow();
    // Zwykła faktura (bez korekty) też nie ma kwot ujemnych
    await expect(system((tx) => tx.expense.create({ data: invoiceData(-100, -23) }))).rejects.toThrow();
  });

  it("osoba wybiera jednostkę i kategorię oraz akceptuje, ale nie zmienia ani nie usuwa danych z faktury", async () => {
    const { id } = await system((tx) => tx.expense.create({ data: invoiceData(50_000, 11_500) }));
    const update = (actor: Actor, data: Prisma.ExpenseUncheckedUpdateInput) =>
      withUser(db, actor, (tx) => tx.expense.update({ where: { id }, data }));

    await update(ewa, { unitId: biuro, categoryId, status: "SUBMITTED", submittedAt: new Date() });
    for (const data of [
      { merchantName: "Inna firma" },
      { documentNumber: "FV/1" },
      { ksefNumber: ksefNumber() },
      { description: "Zmiana" },
      { currency: "EUR" },
      { accountId: ewa.accountId },
      { correction: true },
    ] satisfies Prisma.ExpenseUncheckedUpdateInput[]) {
      await expect(update(ewa, data)).rejects.toThrow();
    }

    const line = await withUser(db, ewa, (tx) => tx.expenseLine.findFirstOrThrow({ where: { expenseId: id } }));
    await expect(
      withUser(db, ewa, (tx) => tx.expenseLine.update({ where: { id: line.id }, data: { description: "Zmiana" } })),
    ).rejects.toThrow();
    await expect(
      withUser(db, ewa, (tx) =>
        tx.expenseLine.create({
          data: {
            id: uuidv7(),
            organizationId: acme,
            expenseId: id,
            position: 2,
            netAmount: 100n,
            vatRate: "RATE_23",
            vatAmount: 23n,
            grossAmount: 123n,
          },
        }),
      ),
    ).rejects.toThrow();
    expect(await withUser(db, ewa, (tx) => tx.expenseLine.deleteMany({ where: { expenseId: id } }))).toEqual({
      count: 0,
    });

    // Osoba nie dołączy własnego pliku ani nie wpisze zdarzenia bez siebie
    const documentId = uuidv7();
    await expect(
      withUser(db, ewa, (tx) =>
        tx.expenseDocument.create({
          data: {
            id: documentId,
            organizationId: acme,
            expenseId: id,
            fileName: "Inny.pdf",
            contentType: "application/pdf",
            sizeBytes: 100,
            sha256: "b".repeat(64),
            storageKey: `expenses/${acme}/${id}/${documentId}`,
            uploadedByAccountId: ewa.accountId,
          },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withUser(db, ewa, (tx) =>
        tx.expenseEvent.create({ data: { id: uuidv7(), organizationId: acme, expenseId: id, type: "SUBMITTED" } }),
      ),
    ).rejects.toThrow();

    // Nie jest to niczyj własny wydatek, więc zaakceptuje go także osoba, która go uzupełniła
    await update(ewa, { status: "APPROVED", decidedAt: new Date(), decidedByAccountId: ewa.accountId });
    expect(await withUser(db, ewa, (tx) => tx.expense.deleteMany({ where: { id } }))).toEqual({ count: 0 });
    expect(await system((tx) => tx.expense.deleteMany({ where: { id } }))).toEqual({ count: 0 });
  });
});

describe("numer KSeF", () => {
  it("jest w firmie tylko raz, a szkic osoby go nie zajmuje", async () => {
    const number = ksefNumber();
    const draft = (actor: Actor) =>
      withUser(db, actor, (tx) =>
        tx.expense.create({
          data: {
            id: uuidv7(),
            organizationId: actor.organizationId,
            accountId: actor.accountId,
            ksefNumber: number,
            unitId: biuro,
            merchantName: "Hurtownia Folia",
            documentDate: new Date("2026-12-07"),
          },
        }),
      );
    const first = await draft(jan);
    const second = await draft(ewa);
    await draft(celina);

    const submit = (actor: Actor, id: string) =>
      withUser(db, actor, (tx) =>
        tx.expense.update({ where: { id }, data: { categoryId, status: "SUBMITTED", submittedAt: new Date() } }),
      );
    await submit(jan, first.id);
    await expect(submit(ewa, second.id)).rejects.toMatchObject({ code: "P2002" });
    await expect(
      system((tx) => tx.expense.create({ data: invoiceData(100, 23, { ksefNumber: number }) })),
    ).rejects.toMatchObject({ code: "P2002" });
    await expect(
      withUser(db, jan, (tx) => tx.expense.update({ where: { id: first.id }, data: { ksefNumber: "123" } })),
    ).rejects.toThrow();
  });
});

describe("ustawienia firmy", () => {
  it("firma widzi i zmienia tylko swoje ustawienia, a wiersz zostaje do usunięcia firmy", async () => {
    await withUser(db, ewa, (tx) =>
      tx.organizationSettings.create({ data: { organizationId: acme, monoriseInvoicesEnabled: false } }),
    );
    expect(await withUser(db, celina, (tx) => tx.organizationSettings.count())).toBe(0);
    await expect(
      withUser(db, celina, (tx) => tx.organizationSettings.create({ data: { organizationId: uuidv7() } })),
    ).rejects.toThrow();
    expect(await withUser(db, ewa, (tx) => tx.organizationSettings.deleteMany())).toEqual({ count: 0 });
  });
});
