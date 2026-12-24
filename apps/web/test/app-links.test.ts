import { MONORISE_APP_URLS } from "@monorise-team/config/apps";
import { describe, expect, it } from "vitest";
import { appSwitchHref } from "@/app/app/app-links";

describe("adresy przełącznika aplikacji", () => {
  it("buduje lokalny link logowania z returnTo=/ i login_hint", () => {
    const href = appSwitchHref("timotime", "anna@acme.test", "http://fynrafinance.localhost:3700");
    expect(href).toBeDefined();
    const url = new URL(href!);
    expect(url.origin).toBe(MONORISE_APP_URLS.local.timotime);
    expect(url.pathname).toBe("/api/auth/sign-in");
    expect(url.searchParams.get("returnTo")).toBe("/");
    expect(url.searchParams.get("login_hint")).toBe("anna@acme.test");
  });

  it("buduje produkcyjny link do Portalu z returnTo=/ i login_hint", () => {
    const href = appSwitchHref("portal", "anna@acme.test", MONORISE_APP_URLS.production.fynrafinance);
    expect(href).toBeDefined();
    const url = new URL(href!);
    expect(url.origin).toBe(MONORISE_APP_URLS.production.portal);
    expect(url.pathname).toBe("/api/auth/sign-in");
    expect(url.searchParams.get("returnTo")).toBe("/");
    expect(url.searchParams.get("login_hint")).toBe("anna@acme.test");
  });

  it("na serwerze testowym prowadzi do aplikacji testowych", () => {
    const href = appSwitchHref("portal", "anna@acme.test", MONORISE_APP_URLS.staging.fynrafinance);
    expect(new URL(href!).origin).toBe(MONORISE_APP_URLS.staging.portal);
  });

  it("nie zwraca linku na podglądzie ani przy nieprawidłowym originie", () => {
    expect(appSwitchHref("timotime", "anna@acme.test", "https://fynrafinance-preview.vercel.app")).toBeUndefined();
    expect(appSwitchHref("portal", "anna@acme.test", "nie-adres")).toBeUndefined();
  });
});
