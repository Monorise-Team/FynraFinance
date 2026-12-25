import { describe, expect, it } from "vitest";
import { ApiError, createClient, type Me } from "../src/index.js";

function fakeFetch(status: number, body: unknown, seen: { url?: string; init?: RequestInit } = {}) {
  return (async (url: string, init?: RequestInit) => {
    seen.url = url;
    seen.init = init;
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
}

const SAMPLE_ME: Me = {
  account: { id: "acc-1", email: "anna@acme.test" },
  employee: { id: "emp-1", firstName: "Anna", lastName: "Nowak", fullName: "Anna Nowak", jobTitle: null },
  organization: { id: "org-1", name: "Acme" },
  apps: { products: ["fynrafinance"], portal: false },
  support: null,
  capabilities: {
    hasProductAccess: true,
    submitExpenses: false,
    readExpenses: true,
    approveExpenses: true,
    manageEntries: false,
    completeInvoices: false,
    readBudgets: false,
    manageBudgets: false,
    readReports: false,
    readLaborCosts: false,
    manageSettings: false,
  },
};

describe("klient API FynraFinance", () => {
  it("w przeglądarce dokleja /api/v1 i wysyła ciasteczko sesji bez nagłówka Authorization", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const client = createClient({ fetch: fakeFetch(200, { data: SAMPLE_ME, meta: {}, error: null }, seen) });
    expect(await client.session.me()).toEqual(SAMPLE_ME);
    expect(seen.url).toBe("/api/v1/me");
    expect(seen.init?.credentials).toBe("same-origin");
    expect((seen.init?.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("przy podanym getToken wysyła nagłówek Authorization i pomija ciasteczka", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const client = createClient({
      baseUrl: "https://fynra.monorise.studio",
      getToken: () => "tajny-token",
      fetch: fakeFetch(200, { data: SAMPLE_ME, meta: {}, error: null }, seen),
    });
    expect(await client.session.me()).toEqual(SAMPLE_ME);
    expect(seen.url).toBe("https://fynra.monorise.studio/api/v1/me");
    expect((seen.init?.headers as Record<string, string>).Authorization).toBe("Bearer tajny-token");
    expect(seen.init?.credentials).toBe("omit");
  });

  it("wylogowanie wysyła POST /api/auth/sign-out z ciasteczkiem i bez śledzenia przekierowań", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const client = createClient({
      baseUrl: "https://fynrafinance.monorise.studio",
      fetch: fakeFetch(302, null, seen),
    });
    await client.session.signOut();
    expect(seen.url).toBe("https://fynrafinance.monorise.studio/api/auth/sign-out");
    expect(seen.init?.method).toBe("POST");
    expect(seen.init?.credentials).toBe("same-origin");
    expect(seen.init?.redirect).toBe("manual");
  });

  it("zamienia błąd API oraz błąd sieci na ApiError z kodem", async () => {
    const productDeniedClient = createClient({
      fetch: fakeFetch(403, {
        data: null,
        meta: { requestId: "req_123" },
        error: {
          code: "PRODUCT_ACCESS_REQUIRED",
          message: "FynraFinance nie jest włączony dla Twojego konta. Poproś Ownera firmy o dostęp.",
          details: [],
        },
      }),
    });
    const denied = await productDeniedClient.session.me().catch((e: unknown) => e);
    expect(denied).toBeInstanceOf(ApiError);
    expect(denied).toMatchObject({ code: "PRODUCT_ACCESS_REQUIRED", status: 403 });

    const offlineClient = createClient({
      fetch: (async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    });
    const networkError = await offlineClient.session.me().catch((e: unknown) => e);
    expect(networkError).toBeInstanceOf(ApiError);
    expect(networkError).toMatchObject({ code: "INTERNAL_ERROR", status: 0 });
  });

  it("obsługuje listę wydatków z kursorem, wysyłanie dokumentu FormData oraz usuwanie 204", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const listClient = createClient({
      fetch: fakeFetch(
        200,
        {
          data: [],
          meta: { requestId: "req_1", nextCursor: "cur_2" },
          error: null,
        },
        seen,
      ),
    });
    const page = await listClient.expenses.list({ scope: "all", status: "SUBMITTED", month: "2026-12", limit: 20 });
    expect(page).toEqual({ items: [], nextCursor: "cur_2" });
    expect(seen.url).toBe("/api/v1/expenses?scope=all&status=SUBMITTED&month=2026-12&limit=20");

    const uploadClient = createClient({
      fetch: fakeFetch(
        201,
        {
          data: {
            id: "doc-1",
            expenseId: "exp-1",
            fileName: "faktura.pdf",
            contentType: "application/pdf",
            sizeBytes: 12,
            sha256: "a".repeat(64),
            uploadedByAccountId: "acc-1",
            createdAt: "2026-12-09T10:00:00.000Z",
            downloadUrl: "/api/v1/expenses/exp-1/documents/doc-1",
          },
          meta: { requestId: "req_2" },
          error: null,
        },
        seen,
      ),
    });
    const uploaded = await uploadClient.expenses.uploadDocument(
      "exp-1",
      new Blob(["%PDF-1.4\n"], { type: "application/pdf" }),
      "faktura.pdf",
    );
    expect(uploaded.id).toBe("doc-1");
    expect(seen.init?.body).toBeInstanceOf(FormData);
    expect((seen.init?.headers as Record<string, string>)["Content-Type"]).toBeUndefined();

    const deleteClient = createClient({
      fetch: (async (url: string, init?: RequestInit) => {
        seen.url = url;
        seen.init = init;
        return new Response(null, { status: 204 });
      }) as unknown as typeof fetch,
    });
    await deleteClient.expenses.delete("exp-1");
    expect(seen.url).toBe("/api/v1/expenses/exp-1");
    expect(seen.init?.method).toBe("DELETE");
  });
});
