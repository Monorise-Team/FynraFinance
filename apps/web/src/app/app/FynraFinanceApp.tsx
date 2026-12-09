"use client";

import {
  ApiError,
  createClient,
  type Expense,
  type ExpenseStatus,
  type FynraFinanceClient,
  type Me,
} from "@fynrafinance/client";
import { Banner, Button, Card, EmptyState, ThemeProvider, ToastProvider, useToast } from "@monorise-team/ui";
import { PiggyBank, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppearanceView } from "./AppearanceView";
import { CategoriesView } from "./components/CategoriesView";
import { ExpenseDetailDialog } from "./components/ExpenseDetailDialog";
import { ExpenseEditorDialog } from "./components/ExpenseEditorDialog";
import { ExpensesView, MyExpensesView } from "./components/ExpenseViews";
import { useLoad } from "./components/use-load";
import { FynraFinanceShell } from "./FynraFinanceShell";
import { LoadErrorView, LoadingView, NoAccessView, SignedOutView } from "./SignedOutView";
import {
  AUTH_ERROR_MESSAGES,
  VIEW_HASHES,
  parseViewFromHash,
  resolveAccessDenialMessage,
  type AppView,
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
    <ThemeProvider>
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
  const [authError, setAuthError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setAuthState("loading");
    setAuthError(null);
    try {
      const profile = await client.session.me();
      setMe(profile);
      setAuthState("signed-in");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setMe(null);
        setAuthState("signed-out");
        return;
      }
      setAuthError(error instanceof Error ? error.message : "Nie udało się połączyć z serwerem FynraFinance.");
      setAuthState("error");
    }
  }, [client]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setActionError(null);
    try {
      const profile = await client.session.me();
      setMe(profile);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setMe(null);
        setAuthState("signed-out");
        return;
      }
      setActionError(error instanceof Error ? error.message : "Nie udało się odświeżyć danych.");
    } finally {
      setRefreshing(false);
    }
  }, [client]);

  useEffect(() => {
    let cancelled = false;
    const reason = new URLSearchParams(window.location.search).get("auth_error");
    client.session.me().then(
      (profile) => {
        if (cancelled) return;
        setMe(profile);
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
  }, [client]);

  const handleSignOut = useCallback(async () => {
    setBusy(true);
    try {
      await client.session.signOut();
      setMe(null);
      setActionError(null);
      setAuthState("signed-out");
    } finally {
      setBusy(false);
    }
  }, [client]);

  const navigateTo = useCallback((view: AppView) => {
    const nextHash = VIEW_HASHES[view];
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
    return <SignedOutView authError={authError} />;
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

  return (
    <SignedInApp
      client={client}
      me={me}
      view={parseViewFromHash(hash)}
      busy={busy}
      refreshing={refreshing}
      actionError={actionError}
      onDismissActionError={dismissActionError}
      onNavigate={navigateTo}
      onRefreshProfile={handleRefresh}
      onSignOut={handleSignOutClick}
    />
  );
}

type EditorState = { expense: Expense | null } | null;

/**
 * Zalogowana aplikacja: jednostki i kategorie z API, widoki, karta wydatku i formularz.
 * Formularz i kartę otwiera też paleta poleceń, więc ich stan jest tutaj, a nie w widokach.
 */
function SignedInApp({
  client,
  me,
  view,
  busy,
  refreshing,
  actionError,
  onDismissActionError,
  onNavigate,
  onRefreshProfile,
  onSignOut,
}: {
  client: FynraFinanceClient;
  me: Me;
  view: AppView;
  busy: boolean;
  refreshing: boolean;
  actionError: string | null;
  onDismissActionError: () => void;
  onNavigate: (view: AppView) => void;
  onRefreshProfile: () => Promise<void>;
  onSignOut: () => void;
}) {
  const toast = useToast();
  const capabilities = me.capabilities;
  const [dataVersion, setDataVersion] = useState(0);
  const [referenceVersion, setReferenceVersion] = useState(0);
  const [editor, setEditor] = useState<EditorState>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [expensesPreset, setExpensesPreset] = useState<{ key: number; status: ExpenseStatus | "" }>(() => ({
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

  const refreshData = useCallback(() => setDataVersion((value) => value + 1), []);
  const refreshReferences = useCallback(() => setReferenceVersion((value) => value + 1), []);

  const handleRefresh = useCallback(() => {
    refreshData();
    refreshReferences();
    void onRefreshProfile();
  }, [onRefreshProfile, refreshData, refreshReferences]);

  const openAddExpense = useCallback(() => {
    if (!capabilities.submitExpenses) return;
    setDetailId(null);
    onNavigate("myExpenses");
    setEditor({ expense: null });
  }, [capabilities.submitExpenses, onNavigate]);

  const openApprovals = useCallback(() => {
    setExpensesPreset((previous) => ({ key: previous.key + 1, status: "SUBMITTED" }));
    onNavigate("expenses");
  }, [onNavigate]);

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

  const unitList = units.value?.units ?? [];
  const categoryList = categories.value ?? [];
  const referenceError = units.error ?? categories.error;

  let content: ReactNode;
  if (view === "appearance") {
    content = <AppearanceView />;
  } else if (view === "settings") {
    content = <CategoriesView client={client} canManage={capabilities.manageSettings} onChanged={refreshReferences} />;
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
      />
    );
  } else if (view === "budgets") {
    content = (
      <StageEmptyView
        title="Budżety"
        icon={<PiggyBank aria-hidden />}
        emptyTitle="Budżety pojawią się w etapie 2"
        emptyDescription="W etapie 2 dojdą przychody, budżety oddziałów i zespołów według kategorii oraz plan a wykonanie."
        busy={busy}
        refreshing={refreshing}
        onRefresh={handleRefresh}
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
      />
    );
  }

  return (
    <FynraFinanceShell
      organizationName={me.organization.name}
      personName={me.employee.fullName}
      capabilities={capabilities}
      view={view}
      busy={busy}
      actionError={actionError}
      onDismissActionError={onDismissActionError}
      onNavigate={onNavigate}
      onAddExpense={openAddExpense}
      onOpenApprovals={openApprovals}
      onRefresh={handleRefresh}
      onSignOut={onSignOut}
    >
      {referenceError && view !== "appearance" ? (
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
          onClose={() => setDetailId(null)}
          onChanged={refreshData}
          onEdit={(expense) => {
            setDetailId(null);
            setEditor({ expense });
          }}
        />
      ) : null}
      {editor ? (
        <ExpenseEditorDialog
          key={editor.expense?.id ?? "new"}
          client={client}
          expense={editor.expense}
          units={unitList}
          myUnitIds={units.value?.myUnitIds ?? []}
          categories={categoryList}
          onClose={() => {
            setEditor(null);
            refreshData();
          }}
          onSaved={handleSaved}
        />
      ) : null}
    </FynraFinanceShell>
  );
}

function StageEmptyView({
  title,
  icon,
  emptyTitle,
  emptyDescription,
  busy,
  refreshing,
  onRefresh,
}: {
  title: string;
  icon: ReactNode;
  emptyTitle: string;
  emptyDescription: string;
  busy: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-text-primary">{title}</h1>
        <Button
          variant="secondary"
          size="sm"
          icon={<RefreshCw aria-hidden />}
          onClick={onRefresh}
          disabled={busy || refreshing}
        >
          {refreshing ? "Odświeżanie…" : "Odśwież"}
        </Button>
      </div>
      <Card surface="middle" className="p-6">
        <EmptyState icon={icon} title={emptyTitle} description={emptyDescription} />
      </Card>
    </div>
  );
}
