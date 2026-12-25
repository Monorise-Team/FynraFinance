import { z } from "zod";

/**
 * Ustawienia firmy w FynraFinance (`/api/v1/settings`). Widzi je i zmienia osoba z `settings.manage` w zakresie
 * całej firmy (ADR-0111).
 */
export const CompanySettings = z.object({
  /** Czy faktury za Monorise mają same stawać się wydatkami (ADR-0127). Domyślnie tak. */
  monoriseInvoices: z.boolean(),
});
export type CompanySettings = z.infer<typeof CompanySettings>;

export const UpdateCompanySettingsInput = z.object({
  monoriseInvoices: z.boolean("Wybierz, czy faktury za Monorise mają same stawać się wydatkami"),
});
export type UpdateCompanySettingsInput = z.infer<typeof UpdateCompanySettingsInput>;
