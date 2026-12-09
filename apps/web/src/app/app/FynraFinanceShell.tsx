"use client";

import {
  AppShell,
  Banner,
  Card,
  CommandPalette,
  ShortcutsHelp,
  SidebarCollapseButton,
  SidebarItem,
  SidebarLink,
  SidebarNav,
  SidebarShell,
  cn,
  useCommandPalette,
  useHotkeys,
  useSidebar,
  type CommandPaletteGroup,
  type CommandPaletteItem,
  type ShortcutHelpCategory,
} from "@monorise-team/ui";
import { Keyboard, Landmark, LogOut, Palette, PiggyBank, Receipt, RefreshCw, Wallet } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { VIEW_HASHES, type AppView } from "./app-views";

export interface FynraFinanceShellProps {
  organizationName: string;
  personName: string;
  view: AppView;
  busy: boolean;
  actionError: string | null;
  onDismissActionError: () => void;
  onNavigate: (view: AppView) => void;
  onRefresh: () => void;
  onSignOut: () => void;
  children: ReactNode;
}

/**
 * Szkielet zalogowanej aplikacji FynraFinance: tapeta pod szklanymi kartami, zwijany pasek boczny,
 * aktywny widok na karcie do czytania, paleta poleceń (⌘K / Ctrl+K) oraz skróty `g …` i `?`.
 */
export function FynraFinanceShell({
  organizationName,
  personName,
  view,
  busy,
  actionError,
  onDismissActionError,
  onNavigate,
  onRefresh,
  onSignOut,
  children,
}: FynraFinanceShellProps) {
  const palette = useCommandPalette();
  const [helpOpen, setHelpOpen] = useState(false);

  const hotkeys = useMemo(
    () => [
      { shortcut: "g m", handler: () => onNavigate("myExpenses") },
      { shortcut: "g e", handler: () => onNavigate("expenses") },
      { shortcut: "g b", handler: () => onNavigate("budgets") },
      { shortcut: "g w", handler: () => onNavigate("appearance") },
    ],
    [onNavigate],
  );

  useHotkeys(hotkeys, { ignoreWhenModalOpen: true });

  const groups = useMemo<CommandPaletteGroup[]>(() => {
    const goItems: CommandPaletteItem[] = [
      {
        id: "go-my-expenses",
        label: "Moje wydatki",
        icon: <Wallet size={16} aria-hidden />,
        shortcut: "g m",
        keywords: ["moje", "wydatki", "paragony", "faktury", "zwroty", "expenses"],
        onSelect: () => onNavigate("myExpenses"),
      },
      {
        id: "go-expenses",
        label: "Wydatki",
        icon: <Receipt size={16} aria-hidden />,
        shortcut: "g e",
        keywords: ["wydatki", "akceptacja", "rozliczenia", "koszty", "expenses"],
        onSelect: () => onNavigate("expenses"),
      },
      {
        id: "go-budgets",
        label: "Budżety",
        icon: <PiggyBank size={16} aria-hidden />,
        shortcut: "g b",
        keywords: ["budzety", "budżety", "plan", "wykonanie", "budgets"],
        onSelect: () => onNavigate("budgets"),
      },
      {
        id: "go-appearance",
        label: "Wygląd",
        icon: <Palette size={16} aria-hidden />,
        shortcut: "g w",
        keywords: ["wyglad", "motyw", "ciemny", "jasny", "tapeta", "ustawienia"],
        onSelect: () => onNavigate("appearance"),
      },
      {
        id: "go-shortcuts",
        label: "Skróty klawiszowe",
        icon: <Keyboard size={16} aria-hidden />,
        shortcut: "shift+?",
        keywords: ["skroty", "klawiatura", "pomoc", "klawisze"],
        onSelect: () => setHelpOpen(true),
      },
    ];

    const actionItems: CommandPaletteItem[] = [
      {
        id: "action-refresh",
        label: "Odśwież",
        icon: <RefreshCw size={16} aria-hidden />,
        keywords: ["odswiez", "pobierz", "aktualizuj", "reload"],
        disabled: busy,
        onSelect: onRefresh,
      },
      {
        id: "action-sign-out",
        label: "Wyloguj",
        icon: <LogOut size={16} aria-hidden />,
        keywords: ["wyloguj", "wyjdz", "sesja", "konto"],
        disabled: busy,
        onSelect: onSignOut,
      },
    ];

    return [
      { id: "go", label: "Przejdź do", items: goItems },
      { id: "actions", label: "Działania", items: actionItems },
    ];
  }, [busy, onNavigate, onRefresh, onSignOut]);

  const shortcutCategories = useMemo<ShortcutHelpCategory[]>(
    () => [
      {
        category: "Ogólne",
        items: [
          { label: "Paleta poleceń", shortcut: "mod+k" },
          { label: "Skróty klawiszowe", shortcut: "shift+?" },
        ],
      },
      {
        category: "Przejdź do",
        items: [
          { label: "Moje wydatki", shortcut: "g m" },
          { label: "Wydatki", shortcut: "g e" },
          { label: "Budżety", shortcut: "g b" },
          { label: "Wygląd", shortcut: "g w" },
        ],
      },
    ],
    [],
  );

  return (
    <AppShell>
      <SidebarShell
        aria-label="Nawigacja FynraFinance"
        footer={<SidebarFooter view={view} busy={busy} onSignOut={onSignOut} />}
      >
        <SidebarHeader organizationName={organizationName} personName={personName} />
        <SidebarNav>
          <SidebarLink
            href={VIEW_HASHES.myExpenses}
            icon={<Wallet aria-hidden />}
            label="Moje wydatki"
            active={view === "myExpenses"}
          />
          <SidebarLink
            href={VIEW_HASHES.expenses}
            icon={<Receipt aria-hidden />}
            label="Wydatki"
            active={view === "expenses"}
          />
          <SidebarLink
            href={VIEW_HASHES.budgets}
            icon={<PiggyBank aria-hidden />}
            label="Budżety"
            active={view === "budgets"}
          />
        </SidebarNav>
      </SidebarShell>

      <Card surface="reading" className="min-w-0 flex-1 overflow-y-auto">
        <main className="mx-auto flex max-w-4xl flex-col gap-6 p-6">
          {actionError ? <Banner tone="danger" message={actionError} onDismiss={onDismissActionError} /> : null}
          {children}
        </main>
      </Card>

      <CommandPalette
        open={palette.open}
        onOpenChange={palette.onOpenChange}
        groups={groups}
        placeholder="Szukaj w FynraFinance…"
        emptyText="Nic nie pasuje."
      />
      <ShortcutsHelp open={helpOpen} onOpenChange={setHelpOpen} bindShortcut categories={shortcutCategories} />
    </AppShell>
  );
}

function SidebarHeader({ organizationName, personName }: { organizationName: string; personName: string }) {
  const { collapsed } = useSidebar();
  if (collapsed) {
    return (
      <div className="flex justify-center pt-3 pb-2" title={`FynraFinance · ${organizationName} · ${personName}`}>
        <span className="flex size-8 items-center justify-center rounded-xl bg-accent text-accent-fg">
          <Landmark className="size-4" aria-hidden />
        </span>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2.5 px-3 pt-3 pb-2">
      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-fg">
        <Landmark className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium tracking-wide text-text-tertiary uppercase">FynraFinance</p>
        <p className="truncate text-sm font-semibold text-text-primary">{organizationName}</p>
        <p className="truncate text-xs text-text-secondary">{personName}</p>
      </div>
    </div>
  );
}

function SidebarFooter({ view, busy, onSignOut }: { view: AppView; busy: boolean; onSignOut: () => void }) {
  const { collapsed } = useSidebar();
  return (
    <div className={cn("flex w-full flex-col gap-1", collapsed && "items-center")}>
      <SidebarLink
        href={VIEW_HASHES.appearance}
        icon={<Palette aria-hidden />}
        label="Wygląd"
        active={view === "appearance"}
      />
      <SidebarItem icon={<LogOut aria-hidden />} label="Wyloguj" onClick={onSignOut} disabled={busy} />
      <SidebarCollapseButton />
    </div>
  );
}
