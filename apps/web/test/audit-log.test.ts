import { describe, expect, it, vi } from "vitest";
import { ApiFailure } from "@/server/api";
import { recordAuditEntry, type AuditEntryInput } from "@/server/audit-log";

const ENTRY: AuditEntryInput = {
  organizationId: "019a0000-0000-7000-8000-000000000001",
  action: "fynrafinance.support.viewed",
  resourceType: "support_view",
  resourceId: "/api/v1/expenses",
  actorAccountId: "019a0000-0000-7000-8000-000000000002",
  metadata: { view: "Lista wydatków" },
};

type CreateEntry = NonNullable<NonNullable<Parameters<typeof recordAuditEntry>[1]>["core"]>["createProductAuditEntry"];

function fakeAudit(answer: () => Promise<unknown>) {
  const create = vi.fn<CreateEntry>(answer as CreateEntry);
  const keys = () => create.mock.calls.map(([request]) => new Headers(request.headers).get("Idempotency-Key"));
  return { core: { createProductAuditEntry: create }, keys, warn: vi.fn() };
}

describe("wpis w dzienniku firmy", () => {
  it("bez `required` awaria Core nie cofa operacji, a powtórzony wpis ma ten sam klucz", async () => {
    const { core, keys, warn } = fakeAudit(() => Promise.reject(new Error("Core nie odpowiada")));
    await recordAuditEntry(ENTRY, { core, warn });
    await recordAuditEntry(ENTRY, { core, warn });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(new Set(keys())).toEqual(new Set(["fynrafinance.support.viewed:/api/v1/expenses"]));
  });

  it("z `required` awaria Core zatrzymuje odczyt błędem 503", async () => {
    const { core, warn } = fakeAudit(() => Promise.reject(new Error("Core nie odpowiada")));
    const failure = await recordAuditEntry(ENTRY, { core, warn, required: true }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiFailure);
    expect(failure).toMatchObject({ status: 503, code: "INTERNAL_ERROR" });
  });

  it("z `required` każde obejrzenie widoku jest osobnym wpisem", async () => {
    const { core, keys, warn } = fakeAudit(() => Promise.resolve({}));
    await recordAuditEntry(ENTRY, { core, warn, required: true });
    await recordAuditEntry(ENTRY, { core, warn, required: true });
    expect(new Set(keys()).size).toBe(2);
    expect(warn).not.toHaveBeenCalled();
  });
});
