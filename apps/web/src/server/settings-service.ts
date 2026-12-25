import "server-only";
import { FYNRAFINANCE_PERMISSIONS, UpdateCompanySettingsInput, type CompanySettings } from "@fynrafinance/contracts";
import { withUser, type Tx } from "@fynrafinance/db";
import type { Caller } from "./auth";
import { getDb } from "./db";
import { assertOrganizationWidePermission } from "./permissions";

/** Ustawienia firmy z bieżącej transakcji; bez wiersza w bazie obowiązują domyślne. */
export async function readCompanySettings(tx: Tx, organizationId: string): Promise<CompanySettings> {
  const row = await tx.organizationSettings.findUnique({ where: { organizationId } });
  return { monoriseInvoices: row?.monoriseInvoicesEnabled ?? true };
}

/** `GET /settings`: ustawienia firmy, tylko z `settings.manage` w zakresie całej firmy (ADR-0111). */
export async function getCompanySettings(caller: Caller): Promise<CompanySettings> {
  await assertOrganizationWidePermission(caller, FYNRAFINANCE_PERMISSIONS.keys["settings.manage"]);
  return withUser(getDb(), caller, (tx) => readCompanySettings(tx, caller.organizationId));
}

/**
 * `PATCH /settings`: czy faktury za Monorise mają same stawać się wydatkami (ADR-0127). Dotyczy następnych faktur:
 * wydatki, które już są, zostają, a pominiętych faktur FynraFinance później nie dodaje.
 */
export async function updateCompanySettings(caller: Caller, raw: unknown): Promise<CompanySettings> {
  await assertOrganizationWidePermission(caller, FYNRAFINANCE_PERMISSIONS.keys["settings.manage"]);
  const { monoriseInvoices } = UpdateCompanySettingsInput.parse(raw);
  const { organizationId } = caller;
  return withUser(getDb(), caller, async (tx) => {
    await tx.organizationSettings.upsert({
      where: { organizationId },
      create: { organizationId, monoriseInvoicesEnabled: monoriseInvoices },
      update: { monoriseInvoicesEnabled: monoriseInvoices },
    });
    return readCompanySettings(tx, organizationId);
  });
}
