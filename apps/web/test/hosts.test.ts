import { describe, expect, it } from "vitest";
import { appHosts, hostname, routeFor } from "@/lib/hosts";

const HOSTS = appHosts(undefined);

describe("dwa adresy z jednej aplikacji", () => {
  it("fynrafinance. pokazuje aplikację: ścieżki przepisuje na /app", () => {
    expect(routeFor("fynrafinance.monorise.studio", "/", HOSTS)).toEqual({ kind: "rewrite", pathname: "/app" });
    expect(routeFor("fynrafinance.localhost", "/issues", HOSTS)).toEqual({ kind: "rewrite", pathname: "/app/issues" });
  });

  it("fynra. pokazuje stronę produktu, a ścieżki /app dają tam 404", () => {
    expect(routeFor("fynra.monorise.studio", "/", HOSTS)).toEqual({ kind: "next" });
    expect(routeFor("fynra.monorise.studio", "/app", HOSTS)).toEqual({ kind: "not-found" });
    expect(routeFor("localhost", "/app/issues", HOSTS)).toEqual({ kind: "not-found" });
  });

  it("czyta nazwę hosta bez portu", () => {
    expect(hostname("FynraFinance.localhost:3700")).toBe("fynrafinance.localhost");
    expect(hostname(null)).toBe("");
  });

  it("lista adresów aplikacji z FYNRAFINANCE_APP_HOSTS", () => {
    expect(appHosts("zadania.example.test, App.Example.test")).toEqual(["zadania.example.test", "app.example.test"]);
  });
});
