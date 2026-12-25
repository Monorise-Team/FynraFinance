"use client";

import type { Capabilities, FynraFinanceClient } from "@fynrafinance/client";
import { AppearanceControls, SettingsLayout, type SettingsNavItem } from "@monorise-team/ui";
import { Palette, ReceiptText, Tags } from "lucide-react";
import type { ReactNode } from "react";
import { isSettingsSection, visibleSettingsSections, type SettingsSection } from "../app-views";
import { CategoriesSettings } from "./CategoriesSettings";
import { InvoicesSettings } from "./InvoicesSettings";

const SECTION_ICONS: Record<SettingsSection, ReactNode> = {
  appearance: <Palette aria-hidden />,
  categories: <Tags aria-hidden />,
  invoices: <ReceiptText aria-hidden />,
};

/**
 * Wspólny ekran ustawień FynraFinance osadzony w karcie aplikacji (`surface="none"`):
 * sekcja „Wygląd” dla wszystkich oraz „Kategorie” i „Faktury za Monorise” dla osób z uprawnieniem `settings.manage`.
 */
export function SettingsView({
  client,
  capabilities,
  section,
  onSectionChange,
  onCategoriesChanged,
}: {
  client: FynraFinanceClient;
  capabilities: Capabilities;
  section: SettingsSection;
  onSectionChange: (section: SettingsSection) => void;
  onCategoriesChanged: () => void;
}) {
  const items: SettingsNavItem[] = visibleSettingsSections(capabilities).map((item) => ({
    id: item.id,
    label: item.label,
    description: item.description,
    href: item.href,
    icon: SECTION_ICONS[item.id],
  }));

  return (
    <SettingsLayout
      surface="none"
      items={items}
      activeId={section}
      onActiveChange={(id) => {
        if (isSettingsSection(id)) onSectionChange(id);
      }}
    >
      {section === "categories" && capabilities.manageSettings ? (
        <CategoriesSettings client={client} onChanged={onCategoriesChanged} />
      ) : section === "invoices" && capabilities.manageSettings ? (
        <InvoicesSettings client={client} />
      ) : (
        <AppearanceControls />
      )}
    </SettingsLayout>
  );
}
