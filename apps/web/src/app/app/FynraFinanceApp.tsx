"use client";

import {
  ApiError,
  createClient,
  type Budget,
  type Expense,
  type FynraFinanceClient,
  type Income,
  type Me,
} from "@fynrafinance/client";
import { Banner, productThemes, ThemeProvider, ToastProvider, useToast } from "@monorise-team/ui";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccountingExportDialog } from "./components/AccountingExportDialog";
import { currentYearInPoland } from "./budget-ui";
import { BudgetDetailDialog } from "./components/BudgetDetailDialog";
import { BudgetEditorDialog } from "./components/BudgetEditorDialog";
import { BudgetsView } from "./components/BudgetsView";
import { ExpenseDetailDialog } from "./components/ExpenseDetailDialog";
import { ExpenseEditorDialog } from "./components/ExpenseEditorDialog";
import { ExpensesView, MyExpensesView, type ExpensesFilter } from "./components/ExpenseViews";
import { IncomeDetailDialog } from "./components/IncomeDetailDialog";
import { IncomeEditorDialog } from "./components/IncomeEditorDialog";
import { IncomesView } from "./components/IncomesView";
import { InboxView } from "./components/InboxView";
import { InvoiceCompletionDialog } from "./components/InvoiceCompletionDialog";
import { ReportsView } from "./components/ReportsView";
import { SettingsView } from "./components/SettingsView";
import { useLoad } from "./components/use-load";
import { FynraFinanceShell } from "./FynraFinanceShell";
import { LoadErrorView, LoadingView, NoAccessView, SignedOutView, SupportEndedView } from "./SignedOutView";
import {
  AUTH_ERROR_MESSAGES,
  SETTINGS_SECTION_HASHES,
  VIEW_HASHES,
  canSeeBudgets,
  parseSettingsSectionFromHash,
  parseViewFromHash,
  resolveAccessDenialMessage,
  supportView,
  type AppView,
  type SettingsSection,
} from "./app-views";

function subscribeHash(onStoreChange: () => void): () => void {
  window.addEventListener("hashchange", onStoreChange);
  window.addEventListener("popstate", onStoreChange);
  return () => {
    window.removeEventListener("hashchange", onStoreChange);
    window.removeEventListener("popstate", onStoreChange);
  };
}

function getHashSnapshot(): string {
  return window.location.hash;
}

function getServerHashSnapshot(): string {
  return "";
}

/** Aplikacja FynraFinance w przeglądarce: sesja BFF w ciasteczku HttpOnly i wspólne API `/api/v1`. */
export function FynraFinanceApp() {
  return (
    <ThemeProvider defaultTheme={productThemes.fynrafinance}>
      <ToastProvider>
        <FynraFinanceContent />
      </ToastProvider>
    </ThemeProvider>
  );
}

function FynraFinanceContent() {
  const client = useMemo(() => createClient(), []);
  const hash = useSyncExternalStore(subscribeHash, getHashSnapshot, getServerHashSnapshot);

  const [me, setMe] = useState<Me | null>(null);
  const [authState, setAuthState] = useState<"loading" | "signed-out" | "signed-in" | "error">("loading");
  // Po końcu sesji operator widzi ekran bez logowania: wraca przez MonoriseAdmin, a nie przez zwykłe logowanie (ADR-0119)
  const [supportSession, setSupportSession] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const applyProfile = useCallback((profile: Me) => {
    setSupportSession(profile.support !== null);
    setMe(profile);
  }, []);

  const endSession = useCallback(() => {
    setMe(null);
    setAuthState("signed-out");
  }, []);

  const reload = useCallback(async () => {
    setAuthState("loading");
    setAuthError(null);
    try {
      applyProfile(await client.session.me());
      setAuthState("signed-in");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        endSession();
        return;
      }
      setAuthError(error instanceof Error ? error.message : "Nie udało się połączyć z serwerem FynraFinance.");
      setAuthState("error");
    }
  }, [client, applyProfile, endSession]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setActionError(null);
    try {
      applyProfile(await client.session.me());
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        endSession();
        return;
      }
      setActionError(error instanceof Error ? error.message : "Nie udało się odświeżyć danych.");
    } finally {
      setRefreshing(false);
    }
  }, [client, applyProfile, endSession]);

  useEffect(() => {
    let cancelled = false;
    const reason = new URLSearchParams(window.location.search).get("auth_error");
    client.session.me().then(
      (profile) => {
        if (cancelled) return;
        applyProfile(profile);
        setAuthState("signed-in");
      },
      (error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 401) {
          setMe(null);
          if (reason) {
            setAuthError(AUTH_ERROR_MESSAGES[reason] ?? AUTH_ERROR_MESSAGES.failed ?? "Nie udało się zalogować.");
          }
          setAuthState("signed-out");
          return;
        }
        setAuthError(error instanceof Error ? error.message : "Nie udało się połączyć z serwerem FynraFinance.");
        setAuthState("error");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, applyProfile]);

  // Zgoda na dostęp serwisowy może się skończyć w trakcie oglądania. Sprawdzamy to co minutę i po powrocie do okna,
  // żeby dane firmy zniknęły z ekranu także bez kliknięcia.
  const isSupport = Boolean(me?.support);
  useEffect(() => {
    if (!isSupport) return;
    const checkSession = () => {
      client.session.me().catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 401) endSession();
      });
    };
    const checkWhenVisible = () => {
      if (document.visibilityState === "visible") checkSession();
    };
    const timer = window.setInterval(checkSession, 60_000);
    document.addEventListener("visibilitychange", checkWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", checkWhenVisible);
    };
  }, [client, endSession, isSupport]);

  const handleSignOut = useCallback(async () => {
    setBusy(true);
    try {
      await client.session.signOut();
      setActionError(null);
      endSession();
    } finally {
      setBusy(false);
    }
  }, [client, endSession]);

  const navigateTo = useCallback((view: AppView) => {
    const nextHash = VIEW_HASHES[view];
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  }, []);

  const navigateToSettings = useCallback((section: SettingsSection) => {
    const nextHash = SETTINGS_SECTION_HASHES[section];
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  }, []);

  const dismissActionError = useCallback(() => {
    setActionError(null);
  }, []);

  const handleSignOutClick = useCallback(() => {
    void handleSignOut();
  }, [handleSignOut]);

  if (authState === "loading") {
    return <LoadingView />;
  }

  if (authState === "signed-out") {
    return supportSession ? <SupportEndedView /> : <SignedOutView authError={authError} />;
  }

  if (authState === "error" || !me) {
    return <LoadErrorView error={authError} onRetry={() => void reload()} />;
  }

  const accessDenialMessage = resolveAccessDenialMessage(me.capabilities);
  if (accessDenialMessage) {
    return (
      <NoAccessView
        me={me}
        message={accessDenialMessage}
        busy={busy}
        onRetry={() => void reload()}
        onSignOut={() => void handleSignOut()}
      />
    );
  }

  const view = parseViewFromHash(hash);
  return (
    <SignedInApp
      client={client}
      me={me}
      view={me.support ? supportView(view) : view}
      settingsSection={parseSettingsSectionFromHash(hash, me.capabilities)}
      busy={busy}
      refreshing={refreshing}
      actionError={actionError}
      onDismissActionError={dismissActionError}
      onNavigate={navigateTo}
      onNavigateSettings={navigateToSettings}
      onRefreshProfile={handleRefresh}
      onSignOut={handleSignOutClick}
    />
  );
}

type EditorState = { expense: Expense | null } | null;
type IncomeEditorState = { income: Income | null } | null;
type BudgetEditorState = { budget: Budget | null } | null;

/** Co ile odświeżać licznik nieprzeczytanych w skrzynce (jak w KivoTasks). */
const INBOX_REFRESH_MS = 60_000;

/**
 * Zalogowana aplikacja: jednostki i kategorie z API, widoki, karty i formularze wydatków, przychodów
 * i budżetów oraz licznik skrzynki. Formularze i karty otwiera też paleta poleceń, więc ich stan jest tutaj.
 */
function SignedInApp({
  client,
  me,
  view,
  settingsSection,
  busy,
  refreshing,
  actionError,
  onDismissActionError,
  onNavigate,
  onNavigateSettings,
  onRefreshProfile,
  onSignOut,
}: {
  client: FynraFinanceClient;
  me: Me;
  view: AppView;
  settingsSection: SettingsSection;
  busy: boolean;
  refreshing: boolean;
  actionError: string | null;
  onDismissActionError: () => void;
  onNavigate: (view: AppView) => void;
  onNavigateSettings: (section: SettingsSection) => void;
  onRefreshProfile: () => Promise<void>;
  onSignOut: () => void;
}) {
  const toast = useToast();
  const capabilities = me.capabilities;
  const isSupport = me.support !== null;
  const [dataVersion, setDataVersion] = useState(0);
  const [referenceVersion, setReferenceVersion] = useState(0);
  const [editor, setEditor] = useState<EditorState>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [incomeEditor, setIncomeEditor] = useState<IncomeEditorState>(null);
  const [incomeDetailId, setIncomeDetailId] = useState<string | null>(null);
  const [budgetEditor, setBudgetEditor] = useState<BudgetEditorState>(null);
  const [budgetDetailId, setBudgetDetailId] = useState<string | null>(null);
  const [budgetYear, setBudgetYear] = useState(() => currentYearInPoland());
  const [exportOpen, setExportOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [expensesPreset, setExpensesPreset] = useState<{ key: number; status: ExpensesFilter }>(() => ({
    key: 0,
    status: capabilities.approveExpenses ? "SUBMITTED" : "",
  }));

  const units = useLoad(
    useCallback(() => client.units.list(), [client]),
    String(referenceVersion),
    "Nie udało się wczytać jednostek firmy.",
  );
  const categories = useLoad(
    useCallback(
      () => client.categories.list(capabilities.manageSettings ? { includeInactive: "true" } : undefined),
      [client, capabilities.manageSettings],
    ),
    String(referenceVersion),
    "Nie udało się wczytać kategorii wydatków.",
  );
  const incomeCategories = useLoad(
    useCallback(
      () => client.incomeCategories.list(capabilities.manageSettings ? { includeInactive: "true" } : undefined),
      [client, capabilities.manageSettings],
    ),
    String(referenceVersion),
    "Nie udało się wczytać kategorii przychodów.",
  );

  const refreshUnread = useCallback(async () => {
    // Operator w trybie wsparcia (ADR-0119) nie ma skrzynki
    if (isSupport) return;
    try {
      const summary = await client.inbox.summary();
      setUnreadCount(summary.unreadCount);
    } catch {
      // Licznik jest pomocniczy: przy błędzie zostaje poprzednia wartość.
    }
  }, [client, isSupport]);

  useEffect(() => {
    if (isSupport) return;
    const first = window.setTimeout(() => void refreshUnread(), 0);
    const timer = window.setInterval(() => void refreshUnread(), INBOX_REFRESH_MS);
    const handleFocus = () => void refreshUnread();
    const handleVisibility = () => {
      if (document.visibilityState === "visible") void refreshUnread();
    };
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [isSupport, refreshUnread]);

  const refreshData = useCallback(() => setDataVersion((value) => value + 1), []);
  const refreshReferences = useCallback(() => setReferenceVersion((value) => value + 1), []);
  /** Po akceptacji wydatku albo zapisie budżetu mogło przyjść ostrzeżenie, więc odświeżamy też licznik. */
  const refreshAfterChange = useCallback(() => {
    refreshData();
    void refreshUnread();
  }, [refreshData, refreshUnread]);

  const handleRefresh = useCallback(() => {
    refreshData();
    refreshReferences();
    void refreshUnread();
    void onRefreshProfile();
  }, [onRefreshProfile, refreshData, refreshReferences, refreshUnread]);

  const closeDialogs = useCallback(() => {
    setDetailId(null);
    setIncomeDetailId(null);
    setBudgetDetailId(null);
  }, []);

  const openAddExpense = useCallback(() => {
    if (!capabilities.submitExpenses) return;
    closeDialogs();
    onNavigate("myExpenses");
    setEditor({ expense: null });
  }, [capabilities.submitExpenses, closeDialogs, onNavigate]);

  const openAddIncome = useCallback(() => {
    if (!capabilities.manageEntries) return;
    closeDialogs();
    onNavigate("incomes");
    setIncomeEditor({ income: null });
  }, [capabilities.manageEntries, closeDialogs, onNavigate]);

  const openAddBudget = useCallback(() => {
    if (!capabilities.manageBudgets) return;
    closeDialogs();
    onNavigate("budgets");
    setBudgetEditor({ budget: null });
  }, [capabilities.manageBudgets, closeDialogs, onNavigate]);

  const openExport = useCallback(() => {
    if (!capabilities.manageEntries) return;
    closeDialogs();
    setExportOpen(true);
  }, [capabilities.manageEntries, closeDialogs]);

  const handleExported = useCallback(
    (fileName: string) => {
      setExportOpen(false);
      toast.toast({ tone: "success", title: "Eksport pobrany.", description: fileName });
    },
    [toast],
  );

  const openExpenses = useCallback(
    (status: ExpensesFilter) => {
      setExpensesPreset((previous) => ({ key: previous.key + 1, status }));
      onNavigate("expenses");
    },
    [onNavigate],
  );
  const openApprovals = useCallback(() => openExpenses("SUBMITTED"), [openExpenses]);

  const handleSaved = useCallback(
    (expense: Expense, submitted: boolean) => {
      setEditor(null);
      refreshData();
      toast.toast({
        tone: "success",
        title: submitted ? "Wydatek złożony. Czeka na akceptację." : "Szkic zapisany.",
        description: expense.merchantName ?? undefined,
      });
    },
    [refreshData, toast],
  );

  const handleIncomeSaved = useCallback(
    (income: Income, created: boolean) => {
      setIncomeEditor(null);
      refreshData();
      toast.toast({
        tone: "success",
        title: created ? "Przychód dodany." : "Przychód zapisany.",
        description: income.customerName,
      });
    },
    [refreshData, toast],
  );

  const handleBudgetSaved = useCallback(
    (budgets: Budget[], created: boolean) => {
      setBudgetEditor(null);
      refreshAfterChange();
      const first = budgets[0];
      if (created && first) {
        setBudgetYear(Number(first.periodStart.slice(0, 4)));
      }
      if (!created && first) setBudgetDetailId(first.id);
      toast.toast({
        tone: "success",
        title: !created
          ? "Budżet zmieniony."
          : budgets.length > 1
            ? `Ustawiono ${budgets.length} budżety.`
            : "Budżet ustawiony.",
        description: first
          ? `${first.unitName ?? "Jednostka"} · ${first.categoryName ?? "Wszystkie wydatki"}`
          : undefined,
      });
    },
    [refreshAfterChange, toast],
  );

  const unitList = units.value?.units ?? [];
  const myUnitIds = units.value?.myUnitIds ?? [];
  const categoryList = categories.value ?? [];
  const incomeCategoryList = incomeCategories.value ?? [];
  const referenceError = units.error ?? categories.error ?? incomeCategories.error;

  let content: ReactNode;
  if (view === "settings") {
    content = (
      <SettingsView
        client={client}
        capabilities={capabilities}
        section={settingsSection}
        onSectionChange={onNavigateSettings}
        onCategoriesChanged={refreshReferences}
      />
    );
  } else if (view === "expenses") {
    content = (
      <ExpensesView
        key={expensesPreset.key}
        client={client}
        capabilities={capabilities}
        units={unitList}
        categories={categoryList}
        version={dataVersion}
        initialStatus={expensesPreset.status}
        onOpen={setDetailId}
        onExport={openExport}
      />
    );
  } else if (view === "incomes") {
    content = (
      <IncomesView
        client={client}
        capabilities={capabilities}
        units={unitList}
        categories={incomeCategoryList}
        version={dataVersion}
        onAdd={openAddIncome}
        onOpen={setIncomeDetailId}
      />
    );
  } else if (view === "budgets") {
    content = (
      <BudgetsView
        client={client}
        capabilities={capabilities}
        units={unitList}
        version={dataVersion}
        year={budgetYear}
        onYearChange={setBudgetYear}
        onAdd={openAddBudget}
        onOpen={setBudgetDetailId}
      />
    );
  } else if (view === "reports") {
    content = (
      <ReportsView
        client={client}
        capabilities={capabilities}
        units={unitList}
        version={dataVersion}
        canDownload={!isSupport}
        onExport={openExport}
      />
    );
  } else if (view === "inbox") {
    content = (
      <InboxView
        client={client}
        version={dataVersion}
        unreadCount={unreadCount}
        onUnreadChanged={(count) => {
          if (count === null) void refreshUnread();
          else setUnreadCount(count);
        }}
        onOpenBudget={setBudgetDetailId}
      />
    );
  } else {
    content = (
      <MyExpensesView
        client={client}
        capabilities={capabilities}
        firstName={me.employee.firstName}
        version={dataVersion}
        onAdd={openAddExpense}
        onOpen={setDetailId}
        onShowInvoices={() => openExpenses("TO_COMPLETE")}
      />
    );
  }

  return (
    <FynraFinanceShell
      organizationName={me.organization.name}
      personName={me.employee.fullName}
      accountEmail={me.account.email}
      apps={me.apps}
      support={me.support}
      capabilities={capabilities}
      view={view}
      busy={busy || refreshing}
      actionError={actionError}
      inboxUnreadCount={unreadCount}
      onDismissActionError={onDismissActionError}
      onNavigate={onNavigate}
      onNavigateSettings={onNavigateSettings}
      onAddExpense={openAddExpense}
      onAddIncome={openAddIncome}
      onAddBudget={openAddBudget}
      onOpenExport={openExport}
      onOpenApprovals={openApprovals}
      onRefresh={handleRefresh}
      onSignOut={onSignOut}
    >
      {referenceError && !(view === "settings" && settingsSection === "appearance") ? (
        <Banner
          tone="warning"
          message={`${referenceError} Lista jednostek albo kategorii może być niepełna.`}
          action={{ label: "Spróbuj ponownie", onClick: refreshReferences }}
        />
      ) : null}
      {content}

      {detailId ? (
        <ExpenseDetailDialog
          key={detailId}
          client={client}
          expenseId={detailId}
          showBudgetImpact={canSeeBudgets(capabilities)}
          canOpenFiles={!isSupport}
          onClose={() => setDetailId(null)}
          onChanged={refreshAfterChange}
          onEdit={(expense) => {
            setDetailId(null);
            setEditor({ expense });
          }}
          onOpenExpense={setDetailId}
        />
      ) : null}
      {editor?.expense?.source === "MONORISE" ? (
        <InvoiceCompletionDialog
          key={editor.expense.id}
          client={client}
          expense={editor.expense}
          units={unitList}
          categories={categoryList}
          onClose={() => {
            setEditor(null);
            refreshData();
          }}
          onSaved={(expense) => handleSaved(expense, true)}
        />
      ) : editor ? (
        <ExpenseEditorDialog
          key={editor.expense?.id ?? "new"}
          client={client}
          expense={editor.expense}
          units={unitList}
          myUnitIds={myUnitIds}
          categories={categoryList}
          onClose={() => {
            setEditor(null);
            refreshData();
          }}
          onSaved={handleSaved}
        />
      ) : null}
      {incomeDetailId ? (
        <IncomeDetailDialog
          key={incomeDetailId}
          client={client}
          incomeId={incomeDetailId}
          canOpenFiles={!isSupport}
          onClose={() => setIncomeDetailId(null)}
          onChanged={refreshData}
          onEdit={(income) => {
            setIncomeDetailId(null);
            setIncomeEditor({ income });
          }}
        />
      ) : null}
      {incomeEditor ? (
        <IncomeEditorDialog
          key={incomeEditor.income?.id ?? "new-income"}
          client={client}
          income={incomeEditor.income}
          units={unitList}
          myUnitIds={myUnitIds}
          categories={incomeCategoryList}
          onClose={() => {
            setIncomeEditor(null);
            refreshData();
          }}
          onSaved={handleIncomeSaved}
        />
      ) : null}
      {budgetDetailId ? (
        <BudgetDetailDialog
          key={`${budgetDetailId}#${dataVersion}`}
          client={client}
          budgetId={budgetDetailId}
          onClose={() => setBudgetDetailId(null)}
          onChanged={refreshAfterChange}
          onEdit={(budget) => {
            setBudgetDetailId(null);
            setBudgetEditor({ budget });
          }}
          onOpenExpense={(expenseId) => {
            setBudgetDetailId(null);
            setDetailId(expenseId);
          }}
        />
      ) : null}
      {budgetEditor ? (
        <BudgetEditorDialog
          key={budgetEditor.budget?.id ?? "new-budget"}
          client={client}
          budget={budgetEditor.budget}
          units={unitList}
          myUnitIds={myUnitIds}
          categories={categoryList}
          defaultYear={budgetYear}
          onClose={() => setBudgetEditor(null)}
          onSaved={handleBudgetSaved}
        />
      ) : null}
      {exportOpen ? (
        <AccountingExportDialog
          client={client}
          units={unitList}
          onClose={() => setExportOpen(false)}
          onDone={handleExported}
        />
      ) : null}
    </FynraFinanceShell>
  );
}
