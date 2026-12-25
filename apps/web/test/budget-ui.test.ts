import { describe, expect, it } from "vitest";
import {
  budgetLevel,
  budgetPeriodLabel,
  budgetPeriodStarts,
  defaultBudgetPeriodStart,
  expensesCountLabel,
  percentOf,
} from "@/app/app/budget-ui";

describe("pomocnicze funkcje ekranu budżetów", () => {
  it("nazywa okresy jak serwer i podaje ich początki w roku", () => {
    expect(budgetPeriodLabel("MONTH", "2027-02-01")).toBe("luty 2027");
    expect(budgetPeriodLabel("QUARTER", "2027-10-01")).toBe("IV kwartał 2027");
    expect(budgetPeriodLabel("YEAR", "2027-01-01")).toBe("rok 2027");
    expect(budgetPeriodStarts("QUARTER", 2027).map((start) => start.value)).toEqual([
      "2027-01-01",
      "2027-04-01",
      "2027-07-01",
      "2027-10-01",
    ]);
    expect(budgetPeriodStarts("MONTH", 2027)).toHaveLength(12);
  });

  it("proponuje bieżący okres w bieżącym roku, a w innym roku pierwszy", () => {
    expect(defaultBudgetPeriodStart("QUARTER", 2026, "2026-12-10")).toBe("2026-10-01");
    expect(defaultBudgetPeriodStart("MONTH", 2026, "2026-12-10")).toBe("2026-12-01");
    expect(defaultBudgetPeriodStart("MONTH", 2027, "2026-12-10")).toBe("2027-01-01");
    expect(defaultBudgetPeriodStart("YEAR", 2026, "2026-12-10")).toBe("2026-01-01");
  });

  it("liczy procent budżetu, a przy przewadze korekt pokazuje 0", () => {
    expect([percentOf(85, 100), percentOf(0, 100), percentOf(-24_600, 100_000)]).toEqual([85, 0, 0]);
  });

  it("zmienia kolor przy 80% i 100% oraz odmienia liczbę wydatków", () => {
    expect([budgetLevel(79), budgetLevel(80), budgetLevel(99), budgetLevel(100)]).toEqual([
      "ok",
      "warning",
      "warning",
      "over",
    ]);
    expect([1, 2, 5, 12, 22, 25].map(expensesCountLabel)).toEqual([
      "1 wydatek",
      "2 wydatki",
      "5 wydatków",
      "12 wydatków",
      "22 wydatki",
      "25 wydatków",
    ]);
  });
});
