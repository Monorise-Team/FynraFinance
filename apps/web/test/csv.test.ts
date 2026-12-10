import { describe, expect, it } from "vitest";
import { csvAmount, csvDocument, csvText } from "@/server/csv";

describe("CSV dla polskiego Excela", () => {
  it("formatuje kwoty z przecinkiem, cytuje separator i chroni przed formułą", () => {
    expect([csvAmount(123456), csvAmount(5), csvAmount(-5), csvAmount(null)]).toEqual(["1234,56", "0,05", "-0,05", ""]);
    expect(csvText('Acme; "Biuro"')).toBe('"Acme; ""Biuro"""');
    expect(csvText("=SUMA(A1)")).toBe("'=SUMA(A1)");
    expect(csvDocument(["Kwota"], [["1,00"]])).toBe("﻿Kwota\r\n1,00\r\n");
  });
});
