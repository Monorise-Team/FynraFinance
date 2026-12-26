"use client";

import {
  AppShell,
  AppSwitcher,
  Banner,
  Card,
  CommandPalette,
  ThemedProductIcon,
  ShortcutsHelp,
  SidebarCollapseButton,
  SidebarItem,
  SidebarLink,
  SidebarNav,
  SidebarShell,
  SupportBanner,
  cn,
  useCommandPalette,
  useHotkeys,
  useSidebar,
  type AppSwitcherApps,
  type CommandPaletteGroup,
  type CommandPaletteItem,
  type ShortcutHelpCategory,
} from "@monorise-team/ui";
import type { Capabilities, Me } from "@fynrafinance/client";
import {
  ArrowLeftRight,
  BarChart3,
  Bell,
  ClipboardCheck,
  FileArchive,
  HandCoins,
  Keyboard,
  LogOut,
  Palette,
  PiggyBank,
  Plus,
  Receipt,
  RefreshCw,
  Settings,
  Tags,
  Target,
  Wallet,
} from "lucide-react";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { appSwitchHref } from "./app-links";
import {
  VIEW_HASHES,
  canSeeBudgets,
  canSeeIncomes,
  switchAccountHref,
  type AppView,
  type SettingsSection,
} from "./app-views";
import { canSeeReports } from "./report-ui";

/** Polecenia dla osoby z firmy, ukryte w trybie wsparcia (ADR-0119). */
const PERSONAL_PALETTE_ITEMS: ReadonlySet<string> = new Set(["go-inbox", "go-my-expenses", "action-switch-account"]);

export interface FynraFinanceShellProps {
  organizationName: string;
  personName: string;
  /** `null` w trybie wsparcia: operator nie przechodzi do innych aplikacji firmy. */
  accountEmail: string | null;
  apps: AppSwitcherApps;
  /** Tryb wsparcia (ADR-0119): pasek z terminem, bez widoków osobistych, innych kont i aplikacji. */
  support: Me["support"];
  capabilities: Capabilities;
  view: AppView;
  busy: boolean;
  actionError: string | null;
  inboxUnreadCount: number;
  onDismissActionError: () => void;
  onNavigate: (view: AppView) => void;
  onNavigateSettings: (section: SettingsSection) => void;
  onAddExpense: () => void;
  onAddIncome: () => void;
  onAddBudget: () => void;
  onOpenExport: () => void;
  onOpenApprovals: () => void;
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
  accountEmail,
  apps,
  support,
  capabilities,
  view,
  busy,
  actionError,
  inboxUnreadCount,
  onDismissActionError,
  onNavigate,
  onNavigateSettings,
  onAddExpense,
  onAddIncome,
  onAddBudget,
  onOpenExport,
  onOpenApprovals,
  onRefresh,
  onSignOut,
  children,
}: FynraFinanceShellProps) {
  const canAdd = capabilities.submitExpenses;
  const canApprove = capabilities.approveExpenses;
  const canSeeTeam = capabilities.readExpenses || capabilities.approveExpenses || capabilities.manageEntries;
  const showIncomes = canSeeIncomes(capabilities);
  const canAddIncome = capabilities.manageEntries;
  const showBudgets = canSeeBudgets(capabilities);
  const canAddBudget = capabilities.manageBudgets;
  const showReports = canSeeReports(capabilities);
  const canExport = capabilities.manageEntries;
  const canManageSettings = capabilities.manageSettings;
  const palette = useCommandPalette();
  const [helpOpen, setHelpOpen] = useState(false);
  const isSupport = support !== null;

  const handleSwitchAccount = useCallback(() => {
    window.location.assign(switchAccountHref(window.location.pathname, window.location.search, window.location.hash));
  }, []);

  const hotkeys = useMemo(
    () => [
      { shortcut: "g n", handler: () => onNavigate("inbox"), enabled: !isSupport },
      { shortcut: "g m", handler: () => onNavigate("myExpenses"), enabled: !isSupport },
      ...(canSeeTeam ? [{ shortcut: "g e", handler: () => onNavigate("expenses") }] : []),
      ...(canApprove ? [{ shortcut: "g a", handler: onOpenApprovals }] : []),
      ...(showIncomes ? [{ shortcut: "g p", handler: () => onNavigate("incomes") }] : []),
      ...(showBudgets ? [{ shortcut: "g b", handler: () => onNavigate("budgets") }] : []),
      ...(showReports ? [{ shortcut: "g r", handler: () => onNavigate("reports") }] : []),
      { shortcut: "g o", handler: () => onNavigate("settings") },
      { shortcut: "g w", handler: () => onNavigateSettings("appearance") },
      ...(canAdd ? [{ shortcut: "n", handler: onAddExpense }] : []),
    ],
    [
      onNavigate,
      onNavigateSettings,
      onOpenApprovals,
      onAddExpense,
      canAdd,
      canApprove,
      canSeeTeam,
      showIncomes,
      showBudgets,
      showReports,
      isSupport,
    ],
  );

  useHotkeys(hotkeys, { ignoreWhenModalOpen: true });

  const groups = useMemo<CommandPaletteGroup[]>(() => {
    const goItems: CommandPaletteItem[] = [
      {
        id: "go-inbox",
        label: "Skrzynka",
        icon: <Bell size={16} aria-hidden />,
        shortcut: "g n",
        keywords: ["skrzynka", "powiadomienia", "ostrzezenia", "ostrzeżenia", "dzwonek", "inbox"],
        onSelect: () => onNavigate("inbox"),
      },
      {
        id: "go-my-expenses",
        label: "Moje wydatki",
        icon: <Wallet size={16} aria-hidden />,
        shortcut: "g m",
        keywords: ["moje", "wydatki", "paragony", "faktury", "zwroty", "expenses"],
        onSelect: () => onNavigate("myExpenses"),
      },
      ...(canSeeTeam
        ? [
            {
              id: "go-expenses",
              label: "Wydatki",
              icon: <Receipt size={16} aria-hidden />,
              shortcut: "g e",
              keywords: ["wydatki", "zespol", "oddzial", "rozliczenia", "koszty", "expenses"],
              onSelect: () => onNavigate("expenses"),
            },
          ]
        : []),
      ...(canApprove
        ? [
            {
              id: "go-approvals",
              label: "Wydatki do akceptacji",
              icon: <ClipboardCheck size={16} aria-hidden />,
              shortcut: "g a",
              keywords: ["akceptacja", "zatwierdz", "do akceptacji", "kierownik", "approve"],
              onSelect: onOpenApprovals,
            },
          ]
        : []),
      ...(showIncomes
        ? [
            {
              id: "go-incomes",
              label: "Przychody",
              icon: <HandCoins size={16} aria-hidden />,
              shortcut: "g p",
              keywords: ["przychody", "sprzedaz", "sprzedaż", "faktury sprzedazy", "wplywy", "incomes"],
              onSelect: () => onNavigate("incomes"),
            },
          ]
        : []),
      ...(showBudgets
        ? [
            {
              id: "go-budgets",
              label: "Budżety",
              icon: <PiggyBank size={16} aria-hidden />,
              shortcut: "g b",
              keywords: ["budzety", "budżety", "plan", "wykonanie", "budgets"],
              onSelect: () => onNavigate("budgets"),
            },
          ]
        : []),
      ...(showReports
        ? [
            {
              id: "go-reports",
              label: "Raporty",
              icon: <BarChart3 size={16} aria-hidden />,
              shortcut: "g r",
              keywords: ["raporty", "wynik", "zestawienie", "przychody i koszty", "rentownosc", "reports"],
              onSelect: () => onNavigate("reports"),
            },
          ]
        : []),
      {
        id: "go-settings",
        label: "Ustawienia",
        icon: <Settings size={16} aria-hidden />,
        shortcut: "g o",
        keywords: ["ustawienia", "opcje", "settings"],
        onSelect: () => onNavigate("settings"),
      },
      {
        id: "go-appearance",
        label: "Wygląd",
        icon: <Palette size={16} aria-hidden />,
        shortcut: "g w",
        keywords: ["wyglad", "motyw", "ciemny", "jasny", "tapeta", "ustawienia"],
        onSelect: () => onNavigateSettings("appearance"),
      },
      ...(canManageSettings
        ? [
            {
              id: "go-settings-categories",
              label: "Kategorie",
              icon: <Tags size={16} aria-hidden />,
              keywords: ["ustawienia", "kategorie", "kategorie wydatkow", "kategorie przychodow", "settings"],
              onSelect: () => onNavigateSettings("categories"),
            },
          ]
        : []),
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
      ...(canAdd
        ? [
            {
              id: "action-add-expense",
              label: "Dodaj wydatek",
              icon: <Plus size={16} aria-hidden />,
              shortcut: "n",
              keywords: ["dodaj", "nowy", "wydatek", "paragon", "faktura", "zwrot"],
              onSelect: onAddExpense,
            },
          ]
        : []),
      ...(canAddIncome
        ? [
            {
              id: "action-add-income",
              label: "Dodaj przychód",
              icon: <HandCoins size={16} aria-hidden />,
              keywords: ["dodaj", "nowy", "przychod", "przychód", "faktura sprzedazy", "sprzedaz"],
              onSelect: onAddIncome,
            },
          ]
        : []),
      ...(canAddBudget
        ? [
            {
              id: "action-add-budget",
              label: "Ustaw budżet",
              icon: <Target size={16} aria-hidden />,
              keywords: ["ustaw", "budzet", "budżet", "plan", "nowy budzet"],
              onSelect: onAddBudget,
            },
          ]
        : []),
      ...(canExport
        ? [
            {
              id: "action-accounting-export",
              label: "Eksport dla biura rachunkowego",
              icon: <FileArchive size={16} aria-hidden />,
              keywords: ["eksport", "biuro", "ksiegowa", "księgowa", "zip", "csv", "dokumenty", "miesiac"],
              onSelect: onOpenExport,
            },
          ]
        : []),
      {
        id: "action-refresh",
        label: "Odśwież",
        icon: <RefreshCw size={16} aria-hidden />,
        keywords: ["odswiez", "pobierz", "aktualizuj", "reload"],
        disabled: busy,
        onSelect: onRefresh,
      },
      {
        id: "action-switch-account",
        label: "Przełącz konto",
        icon: <ArrowLeftRight size={16} aria-hidden />,
        keywords: ["przelacz", "zmien", "konto", "inne konto", "switch", "account"],
        disabled: busy,
        onSelect: handleSwitchAccount,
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

    const isAvailable = (item: CommandPaletteItem) => !isSupport || !PERSONAL_PALETTE_ITEMS.has(item.id);
    return [
      { id: "go", label: "Przejdź do", items: goItems.filter(isAvailable) },
      { id: "actions", label: "Działania", items: actionItems.filter(isAvailable) },
    ];
  }, [
    busy,
    onNavigate,
    onNavigateSettings,
    onAddExpense,
    onAddIncome,
    onAddBudget,
    onOpenExport,
    onOpenApprovals,
    onRefresh,
    handleSwitchAccount,
    onSignOut,
    canAdd,
    canApprove,
    canSeeTeam,
    showIncomes,
    canAddIncome,
    showBudgets,
    canAddBudget,
    showReports,
    canExport,
    canManageSettings,
    isSupport,
  ]);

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
          ...(isSupport
            ? []
            : [
                { label: "Skrzynka", shortcut: "g n" },
                { label: "Moje wydatki", shortcut: "g m" },
              ]),
          ...(canSeeTeam ? [{ label: "Wydatki", shortcut: "g e" }] : []),
          ...(canApprove ? [{ label: "Wydatki do akceptacji", shortcut: "g a" }] : []),
          ...(showIncomes ? [{ label: "Przychody", shortcut: "g p" }] : []),
          ...(showBudgets ? [{ label: "Budżety", shortcut: "g b" }] : []),
          ...(showReports ? [{ label: "Raporty", shortcut: "g r" }] : []),
          { label: "Ustawienia", shortcut: "g o" },
          { label: "Wygląd", shortcut: "g w" },
        ],
      },
      ...(canAdd ? [{ category: "Wydatki", items: [{ label: "Dodaj wydatek", shortcut: "n" }] }] : []),
    ],
    [canAdd, canApprove, canSeeTeam, showIncomes, showBudgets, showReports, isSupport],
  );

  return (
    <AppShell titleBar={support ? <SupportBanner expiresAt={support.expiresAt} /> : undefined}>
      <SidebarShell
        aria-label="Nawigacja FynraFinance"
        footer={
          <SidebarFooter
            view={view}
            busy={busy}
            onSwitchAccount={isSupport ? undefined : handleSwitchAccount}
            onSignOut={onSignOut}
          />
        }
      >
        <SidebarHeader
          organizationName={organizationName}
          personName={personName}
          accountEmail={accountEmail}
          apps={apps}
        />
        <SidebarNav>
          {isSupport ? null : (
            <>
              <SidebarLink
                href={VIEW_HASHES.inbox}
                icon={<Bell aria-hidden />}
                label="Skrzynka"
                count={inboxUnreadCount > 0 ? inboxUnreadCount : undefined}
                active={view === "inbox"}
                aria-label={inboxUnreadCount > 0 ? `Skrzynka, nieprzeczytane: ${inboxUnreadCount}` : "Skrzynka"}
              />
              <SidebarLink
                href={VIEW_HASHES.myExpenses}
                icon={<Wallet aria-hidden />}
                label="Moje wydatki"
                active={view === "myExpenses"}
              />
            </>
          )}
          {canSeeTeam ? (
            <SidebarLink
              href={VIEW_HASHES.expenses}
              icon={<Receipt aria-hidden />}
              label="Wydatki"
              active={view === "expenses"}
            />
          ) : null}
          {showIncomes ? (
            <SidebarLink
              href={VIEW_HASHES.incomes}
              icon={<HandCoins aria-hidden />}
              label="Przychody"
              active={view === "incomes"}
            />
          ) : null}
          {showBudgets ? (
            <SidebarLink
              href={VIEW_HASHES.budgets}
              icon={<PiggyBank aria-hidden />}
              label="Budżety"
              active={view === "budgets"}
            />
          ) : null}
          {showReports ? (
            <SidebarLink
              href={VIEW_HASHES.reports}
              icon={<BarChart3 aria-hidden />}
              label="Raporty"
              active={view === "reports"}
            />
          ) : null}
        </SidebarNav>
      </SidebarShell>

      <Card surface="reading" className="relative min-w-0 flex-1 overflow-y-auto">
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

function SidebarHeader({
  organizationName,
  personName,
  accountEmail,
  apps,
}: {
  organizationName: string;
  personName: string;
  accountEmail: string | null;
  apps: AppSwitcherApps;
}) {
  const { collapsed } = useSidebar();
  const switcher =
    accountEmail === null ? null : (
      <AppSwitcher
        apps={apps}
        current="fynrafinance"
        hrefFor={(app) => appSwitchHref(app, accountEmail, window.location.origin)}
        className={collapsed ? undefined : "-my-1.5"}
      />
    );
  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-2 pt-3 pb-2">
        <div title={`FynraFinance · ${organizationName} · ${personName}`}>
          <ThemedProductIcon product="fynrafinance" size={32} alt="" />
        </div>
        {switcher}
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2.5 px-3 pt-3 pb-2">
      <ThemedProductIcon product="fynrafinance" size={32} alt="" className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium tracking-wide text-text-tertiary uppercase">FynraFinance</p>
          {switcher}
        </div>
        <p className="truncate text-sm font-semibold text-text-primary">{organizationName}</p>
        <p className="truncate text-xs text-text-secondary">{personName}</p>
      </div>
    </div>
  );
}

function SidebarFooter({
  view,
  busy,
  onSwitchAccount,
  onSignOut,
}: {
  view: AppView;
  busy: boolean;
  onSwitchAccount?: () => void;
  onSignOut: () => void;
}) {
  const { collapsed } = useSidebar();
  return (
    <div className={cn("flex w-full flex-col gap-1", collapsed && "items-center")}>
      <SidebarLink
        href={VIEW_HASHES.settings}
        icon={<Settings aria-hidden />}
        label="Ustawienia"
        active={view === "settings"}
      />
      {onSwitchAccount ? (
        <SidebarItem
          icon={<ArrowLeftRight aria-hidden />}
          label="Przełącz konto"
          onClick={onSwitchAccount}
          disabled={busy}
        />
      ) : null}
      <SidebarItem icon={<LogOut aria-hidden />} label="Wyloguj" onClick={onSignOut} disabled={busy} />
      <SidebarCollapseButton />
    </div>
  );
}
