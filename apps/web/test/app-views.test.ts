import type { Capabilities } from "@fynrafinance/client";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_NO_ACCESS_MESSAGE,
  normalizeAppPathname,
  parseViewFromHash,
  resolveAccessDenialMessage,
  sanitizeReturnTo,
  switchAccountHref,
} from "@/app/app/app-views";

const NO_PERMISSIONS: Capabilities = {
  hasProductAccess: false,
  submitExpenses: false,
  readExpenses: false,
  approveExpenses: false,
  manageEntries: false,
  readBudgets: false,
  manageBudgets: false,
  readReports: false,
  manageSettings: false,
};

describe("rozpoznawanie widoku z fragmentu adresu (hash)", () => {
  it("domyślnie i dla nieznanych fragmentów wybiera widok Moje wydatki", () => {
    expect(parseViewFromHash("")).toBe("myExpenses");
    expect(parseViewFromHash("#moje-wydatki")).toBe("myExpenses");
    expect(parseViewFromHash("#nieznany")).toBe("myExpenses");
  });

  it("rozpoznaje widoki Wydatki, Budżety i Wygląd niezależnie od wielkości liter", () => {
    expect(parseViewFromHash("#wydatki")).toBe("expenses");
    expect(parseViewFromHash("#WYDATKI")).toBe("expenses");
    expect(parseViewFromHash("#budzety")).toBe("budgets");
    expect(parseViewFromHash("#przychody")).toBe("incomes");
    expect(parseViewFromHash("#SKRZYNKA")).toBe("inbox");
    expect(parseViewFromHash("#ustawienia")).toBe("settings");
    expect(parseViewFromHash("#wyglad")).toBe("appearance");
    expect(parseViewFromHash(" #WYGLAD ")).toBe("appearance");
  });
});

describe("stan dostępu do aplikacji na podstawie capabilities", () => {
  it("blokuje dostęp, gdy konto nie ma włączonego produktu FynraFinance", () => {
    expect(resolveAccessDenialMessage(NO_PERMISSIONS)).toBe(DEFAULT_NO_ACCESS_MESSAGE);
  });

  it("wpuszcza osobę z dostępem do produktu nawet bez ról, bo własne wydatki nie wymagają uprawnień (ADR-0111)", () => {
    expect(resolveAccessDenialMessage({ ...NO_PERMISSIONS, hasProductAccess: true })).toBeNull();
    expect(
      resolveAccessDenialMessage({
        ...NO_PERMISSIONS,
        hasProductAccess: true,
        submitExpenses: true,
        readExpenses: true,
        readBudgets: true,
      }),
    ).toBeNull();
  });
});

describe("adres powrotu po zalogowaniu", () => {
  it("usuwa przedrostek /app i zostawia tylko ścieżkę w aplikacji", () => {
    expect(normalizeAppPathname("/app")).toBe("/");
    expect(normalizeAppPathname("/app/wydatki?x=1#y")).toBe("/wydatki");
    expect(sanitizeReturnTo("/app/wydatki", "x=1")).toBe("/wydatki?x=1");
  });

  it("nigdy nie pozwala wrócić na inny host", () => {
    expect(sanitizeReturnTo("//evil.example")).toBe("/");
    expect(sanitizeReturnTo("https://evil.example/")).toBe("/");
  });
});

describe("adres przełączenia konta", () => {
  it("przekazuje bieżącą ścieżkę i parametry zapytania w returnTo", () => {
    expect(switchAccountHref("/app/wydatki", "?status=draft")).toBe(
      "/api/auth/sign-in?prompt=select_account&returnTo=%2Fwydatki%3Fstatus%3Ddraft",
    );
  });

  it("zachowuje fragment widoku (hash), gdy ścieżka jest bezpieczna", () => {
    expect(switchAccountHref("/", "", "#expenses")).toBe(
      "/api/auth/sign-in?prompt=select_account&returnTo=%2F%23expenses",
    );
    expect(switchAccountHref("/app/wydatki", "?status=draft", "#wydatki")).toBe(
      "/api/auth/sign-in?prompt=select_account&returnTo=%2Fwydatki%3Fstatus%3Ddraft%23wydatki",
    );
  });

  it("zastępuje niebezpieczną ścieżkę //evil.test adresem głównym", () => {
    expect(switchAccountHref("//evil.test")).toBe("/api/auth/sign-in?prompt=select_account&returnTo=%2F");
    expect(switchAccountHref("//evil.test", "?x=1")).toBe("/api/auth/sign-in?prompt=select_account&returnTo=%2F");
    expect(switchAccountHref("//evil.test", "?x=1", "#expenses")).toBe(
      "/api/auth/sign-in?prompt=select_account&returnTo=%2F",
    );
  });

  it("usuwa parametr auth_error i zostawia pozostałe parametry", () => {
    expect(switchAccountHref("/wydatki", "?auth_error=expired&status=submitted")).toBe(
      "/api/auth/sign-in?prompt=select_account&returnTo=%2Fwydatki%3Fstatus%3Dsubmitted",
    );
    expect(switchAccountHref("/wydatki", "?auth_error=denied")).toBe(
      "/api/auth/sign-in?prompt=select_account&returnTo=%2Fwydatki",
    );
  });
});
