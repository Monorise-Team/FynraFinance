"use client";

import type { Capabilities, FynraFinanceClient } from "@fynrafinance/client";
import { AppearanceControls, SettingsLayout, type SettingsNavItem } from "@monorise-team/ui";
import { Palette, Tags } from "lucide-react";
import { isSettingsSection, visibleSettingsSections, type SettingsSection } from "../app-views";
import { CategoriesSettings } from "./CategoriesSettings";

/**
 * Wspólny ekran ustawień FynraFinance osadzony w karcie aplikacji (`surface="none"`):
 * sekcja „Wygląd” dla wszystkich i sekcja „Kategorie” dla osób z uprawnieniem `settings.manage`.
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
    icon: item.id === "categories" ? <Tags aria-hidden /> : <Palette aria-hidden />,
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
      ) : (
        <AppearanceControls />
      )}
    </SettingsLayout>
  );
}
