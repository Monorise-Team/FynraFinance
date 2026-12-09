import { describe, expect, it } from "vitest";
import { detectDocumentContentType } from "@/server/document-helpers";
import {
  computeLineAmounts,
  computePlnAmounts,
  ExpenseMathError,
  formatRatePl,
  nbpDateWindow,
  normalizeMerchantTaxId,
} from "@/server/expense-math";

describe("obliczenia wydatków, kursów NBP i wykrywanie plików", () => {
  it("wylicza VAT round-half-up, akceptuje własny VAT i pilnuje stawek bez VAT", () => {
    expect(computeLineAmounts({ netAmount: 50000, vatRate: "23" })).toEqual({
      netAmount: 50000,
      vatRate: "23",
      vatAmount: 11500,
      grossAmount: 61500,
    });

    // 102 * 0.23 = 23.46 -> 23; 100 * 0.085 lub 150 * 0.05 = 7.5 -> 8 (half-up)
    expect(computeLineAmounts({ netAmount: 150, vatRate: "5" })).toEqual({
      netAmount: 150,
      vatRate: "5",
      vatAmount: 8,
      grossAmount: 158,
    });

    expect(computeLineAmounts({ netAmount: 1000, vatRate: "8", vatAmount: 81 })).toEqual({
      netAmount: 1000,
      vatRate: "8",
      vatAmount: 81,
      grossAmount: 1081,
    });

    expect(computeLineAmounts({ netAmount: 12000, vatRate: "zw" })).toEqual({
      netAmount: 12000,
      vatRate: "zw",
      vatAmount: 0,
      grossAmount: 12000,
    });

    expect(() => computeLineAmounts({ netAmount: 12000, vatRate: "oo", vatAmount: 100 })).toThrow(ExpenseMathError);
    expect(() => computeLineAmounts({ netAmount: 0, vatRate: "0" })).toThrow(ExpenseMathError);
  });

  it("przelicza kwoty walutowe na PLN przez Prisma.Decimal (half-up) i formatuje kurs", () => {
    // 10000 * 4.29545 = 42954.5 -> 42955; 2300 * 4.29545 = 9879.535 -> 9880; brutto = 52835
    expect(computePlnAmounts({ netAmount: 10000, vatAmount: 2300 }, "4.29545")).toEqual({
      netAmountPln: 42955,
      vatAmountPln: 9880,
      grossAmountPln: 52835,
    });

    expect(formatRatePl("4.3")).toBe("4,3000");
    expect(formatRatePl("4.2954")).toBe("4,2954");
    expect(normalizeMerchantTaxId(" pl 123-456-32-18 ")).toBe("PL1234563218");
    expect(normalizeMerchantTaxId("   ")).toBeNull();
  });

  it("wyznacza okno 10 dni roboczych przed datą dokumentu dla tabeli A NBP", () => {
    expect(nbpDateWindow("2026-12-07")).toEqual({ from: "2026-11-27", to: "2026-12-06" });
    expect(nbpDateWindow("2026-01-05")).toEqual({ from: "2025-12-26", to: "2026-01-04" });
  });

  it("rozpoznaje PNG, JPEG, WebP, HEIC i PDF wyłącznie po bajtach magicznych", () => {
    expect(detectDocumentContentType(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]))).toBe(
      "application/pdf",
    );
    expect(detectDocumentContentType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      "image/png",
    );
    expect(detectDocumentContentType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(
      detectDocumentContentType(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]),
      ),
    ).toBe("image/webp");
    expect(
      detectDocumentContentType(
        new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]),
      ),
    ).toBe("image/heic");
    expect(detectDocumentContentType(new TextEncoder().encode("<html><script>alert(1)</script></html>"))).toBeNull();
  });
});
