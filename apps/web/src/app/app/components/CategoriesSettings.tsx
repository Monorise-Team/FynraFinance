"use client";

import type { FynraFinanceClient } from "@fynrafinance/client";
import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  InputDialog,
  Select,
  Skeleton,
  TextField,
  useToast,
} from "@monorise-team/ui";
import { Coins, Pencil, Plus, Power, Trash2 } from "lucide-react";
import { useCallback, useMemo, useState, type FormEvent } from "react";
import { formatApiError } from "../expense-ui";
import { useLoad } from "./use-load";

/**
 * Kategorie wydatków i przychodów dla całej firmy (uprawnienie `settings.manage` w zakresie całej firmy).
 */
export function CategoriesSettings({ client, onChanged }: { client: FynraFinanceClient; onChanged: () => void }) {
  const expenseApi = useMemo<CategoryApi>(
    () => ({
      list: () => client.categories.list({ includeInactive: "true" }),
      create: (name) => client.categories.create({ name }),
      update: (id, input) => client.categories.update(id, input),
      delete: (id) => client.categories.delete(id),
    }),
    [client],
  );
  const incomeApi = useMemo<CategoryApi>(
    () => ({
      list: () => client.incomeCategories.list({ includeInactive: "true" }),
      create: (name) => client.incomeCategories.create({ name }),
      update: (id, input) => client.incomeCategories.update(id, input),
      delete: (id) => client.incomeCategories.delete(id),
    }),
    [client],
  );

  return (
    <div className="flex flex-col gap-5">
      <CategoriesSection
        api={expenseApi}
        title="Kategorie wydatków"
        description="Np. Paliwo, Podróże i noclegi, Szkolenia. Osoba wybiera kategorię przy dodawaniu wydatku, a budżety liczą się według kategorii."
        laborCostHint="Np. „Lista płac”. Wynik po kosztach pracy pominie jej wydatki w miesiącach, za które są sumy z HiraHR, żeby nie liczyć ich dwa razy."
        placeholder="Np. Paliwo"
        usedIn="wydatkach"
        onChanged={onChanged}
      />
      <CategoriesSection
        api={incomeApi}
        title="Kategorie przychodów"
        description="Np. Sprzedaż usług, Dotacje i dofinansowania, Odsetki. Księgowość wybiera kategorię przy wpisywaniu przychodu."
        placeholder="Np. Sprzedaż usług"
        usedIn="przychodach"
        onChanged={onChanged}
      />
    </div>
  );
}

interface CategoryItem {
  id: string;
  name: string;
  active: boolean;
  /** Tylko kategorie wydatków: pieniądze, które są też w kosztach pracy z HiraHR (ADR-0128). */
  laborCost?: boolean;
}

interface CategoryApi {
  list: () => Promise<CategoryItem[]>;
  create: (name: string) => Promise<unknown>;
  update: (id: string, input: { name?: string; active?: boolean; laborCost?: boolean }) => Promise<unknown>;
  delete: (id: string) => Promise<void>;
}

/**
 * Lista kategorii z dodawaniem, zmianą nazwy, wyłączaniem i usuwaniem. Wyłączona kategoria zostaje
 * na starych dokumentach, ale nie da się jej wybrać w nowych; użytej kategorii nie da się usunąć.
 */
function CategoriesSection({
  api,
  title,
  description,
  laborCostHint,
  placeholder,
  usedIn,
  onChanged,
}: {
  api: CategoryApi;
  title: string;
  description: string;
  /** Wyjaśnienie oznaczenia „Koszty pracy”; bez niego kategorii nie da się tak oznaczyć. */
  laborCostHint?: string;
  placeholder: string;
  /** Miejscownik, np. „wydatkach”, w zdaniu o kategorii, której nie da się usunąć. */
  usedIn: string;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [version, setVersion] = useState(0);
  const [name, setName] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toRename, setToRename] = useState<CategoryItem | null>(null);
  const [toDelete, setToDelete] = useState<CategoryItem | null>(null);

  const loaded = useLoad(
    useCallback(() => api.list(), [api]),
    String(version),
    "Nie udało się wczytać kategorii.",
  );

  const run = async (action: () => Promise<unknown>, success: string, fallback: string): Promise<boolean> => {
    setWorking(true);
    setError(null);
    try {
      await action();
      toast.toast({ tone: "success", title: success });
      setVersion((value) => value + 1);
      onChanged();
      return true;
    } catch (failure) {
      setError(formatApiError(failure, fallback));
      return false;
    } finally {
      setWorking(false);
    }
  };

  const handleAdd = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Podaj nazwę kategorii.");
      return;
    }
    const added = await run(
      () => api.create(trimmed),
      `Dodano kategorię „${trimmed}”.`,
      "Nie udało się dodać kategorii.",
    );
    if (added) setName("");
  };

  const markLaborCost = (category: CategoryItem, laborCost: boolean) =>
    run(
      () => api.update(category.id, { laborCost }),
      laborCost ? `„${category.name}” to teraz koszty pracy.` : `„${category.name}” to znów zwykła kategoria.`,
      "Nie udało się zmienić kategorii.",
    );

  const categories = loaded.value ?? [];
  const unmarked = categories.filter((category) => category.active && !category.laborCost);

  return (
    <>
      <Card surface="middle" className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-base font-semibold text-text-primary">{title}</h3>
          <p className="text-sm text-text-secondary">{description}</p>
        </div>

        <form onSubmit={(event) => void handleAdd(event)} className="flex flex-wrap items-end gap-2">
          <div className="min-w-[min(14rem,100%)] flex-1">
            <TextField
              label="Nowa kategoria"
              placeholder={placeholder}
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <Button variant="primary" size="sm" type="submit" icon={<Plus aria-hidden />} disabled={working}>
            Dodaj
          </Button>
        </form>

        {error ? <Banner tone="danger" message={error} onDismiss={() => setError(null)} /> : null}
        {loaded.error ? <Banner tone="danger" message={loaded.error} /> : null}
        {!loaded.value && !loaded.error ? <Skeleton className="h-24" /> : null}
        {loaded.value && categories.length === 0 ? (
          <p className="text-sm text-text-secondary">Nie ma jeszcze kategorii. Dodaj pierwszą powyżej.</p>
        ) : null}

        {categories.length > 0 ? (
          <ul className="flex flex-col divide-y divide-border-primary">
            {categories.map((category) => (
              <li key={category.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="flex items-center gap-2">
                  <span className={category.active ? "text-sm text-text-primary" : "text-sm text-text-tertiary"}>
                    {category.name}
                  </span>
                  {category.laborCost ? <Badge tone="accent">Koszty pracy</Badge> : null}
                  {category.active ? null : <Badge tone="neutral">Wyłączona</Badge>}
                </span>
                <span className="flex flex-wrap gap-1">
                  <Button
                    variant="ghost"
                    size="xs"
                    icon={<Pencil aria-hidden />}
                    disabled={working}
                    aria-label={`Zmień nazwę kategorii ${category.name}`}
                    onClick={() => setToRename(category)}
                  >
                    Zmień nazwę
                  </Button>
                  {category.laborCost ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      icon={<Coins aria-hidden />}
                      disabled={working}
                      aria-label={`Kategoria ${category.name} to nie koszty pracy`}
                      onClick={() => void markLaborCost(category, false)}
                    >
                      To nie koszty pracy
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="xs"
                    icon={<Power aria-hidden />}
                    disabled={working}
                    aria-label={`${category.active ? "Wyłącz" : "Włącz"} kategorię ${category.name}`}
                    onClick={() =>
                      void run(
                        () => api.update(category.id, { active: !category.active }),
                        category.active ? `Wyłączono „${category.name}”.` : `Włączono „${category.name}”.`,
                        "Nie udało się zmienić kategorii.",
                      )
                    }
                  >
                    {category.active ? "Wyłącz" : "Włącz"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    icon={<Trash2 aria-hidden />}
                    disabled={working}
                    aria-label={`Usuń kategorię ${category.name}`}
                    onClick={() => setToDelete(category)}
                  >
                    Usuń
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        ) : null}

        {laborCostHint && unmarked.length > 0 ? (
          <div className="border-t border-border-primary pt-4">
            <Select
              label="Oznacz kategorię jako koszty pracy"
              hint={laborCostHint}
              value=""
              disabled={working}
              onChange={(event) => {
                const category = unmarked.find((item) => item.id === event.target.value);
                if (category) void markLaborCost(category, true);
              }}
            >
              <option value="">Wybierz kategorię</option>
              {unmarked.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
      </Card>

      <InputDialog
        open={toRename !== null}
        onOpenChange={(open) => {
          if (!open) setToRename(null);
        }}
        title="Zmień nazwę kategorii"
        label="Nazwa"
        defaultValue={toRename?.name ?? ""}
        validate={(value) => {
          if (!value.trim()) return "Podaj nazwę kategorii";
          return value.trim().length > 80 ? "Najwyżej 80 znaków" : null;
        }}
        confirmLabel="Zapisz"
        onConfirm={(value) => {
          const category = toRename;
          setToRename(null);
          if (category) {
            void run(
              () => api.update(category.id, { name: value.trim() }),
              "Nazwa zmieniona.",
              "Nie udało się zmienić nazwy.",
            );
          }
        }}
      />
      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(open) => {
          if (!open) setToDelete(null);
        }}
        title="Usunąć kategorię?"
        description={
          toDelete
            ? `„${toDelete.name}” zniknie z listy. Kategorii użytej w ${usedIn} nie da się usunąć: wtedy ją wyłącz.`
            : ""
        }
        confirmLabel="Usuń"
        danger
        onConfirm={() => {
          const category = toDelete;
          setToDelete(null);
          if (category) {
            void run(() => api.delete(category.id), `Usunięto „${category.name}”.`, "Nie udało się usunąć kategorii.");
          }
        }}
      />
    </>
  );
}
