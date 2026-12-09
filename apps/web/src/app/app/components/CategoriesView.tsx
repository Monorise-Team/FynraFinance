"use client";

import type { ExpenseCategory, FynraFinanceClient } from "@fynrafinance/client";
import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  InputDialog,
  Skeleton,
  TextField,
  useToast,
} from "@monorise-team/ui";
import { Pencil, Plus, Power, Tags, Trash2 } from "lucide-react";
import { useCallback, useState, type FormEvent } from "react";
import { formatApiError } from "../expense-ui";
import { useLoad } from "./use-load";

/**
 * Ustawienia → Kategorie wydatków (uprawnienie `settings.manage`): dodanie, zmiana nazwy, wyłączenie
 * i usunięcie. Wyłączona kategoria zostaje na starych wydatkach, ale nie da się jej wybrać w nowych.
 */
export function CategoriesView({
  client,
  canManage,
  onChanged,
}: {
  client: FynraFinanceClient;
  canManage: boolean;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [version, setVersion] = useState(0);
  const [name, setName] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toRename, setToRename] = useState<ExpenseCategory | null>(null);
  const [toDelete, setToDelete] = useState<ExpenseCategory | null>(null);

  const loaded = useLoad(
    useCallback(() => client.categories.list({ includeInactive: "true" }), [client]),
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
      () => client.categories.create({ name: trimmed }),
      `Dodano kategorię „${trimmed}”.`,
      "Nie udało się dodać kategorii.",
    );
    if (added) setName("");
  };

  if (!canManage) {
    return (
      <div className="flex flex-col gap-5">
        <h1 className="text-xl font-semibold text-text-primary">Ustawienia</h1>
        <Card surface="middle" className="p-6">
          <EmptyState
            icon={<Tags aria-hidden />}
            title="Ustawienia zmienia księgowość"
            description="Kategorie wydatków i inne ustawienia firmy zmieniają osoby z uprawnieniem do ustawień FynraFinance."
          />
        </Card>
      </div>
    );
  }

  const categories = loaded.value ?? [];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-text-primary">Ustawienia</h1>
        <p className="text-sm text-text-secondary">Ustawienia FynraFinance dla całej firmy.</p>
      </div>
      <Card surface="middle" className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-base font-semibold text-text-primary">Kategorie wydatków</h2>
          <p className="text-sm text-text-secondary">
            Np. Paliwo, Podróże i noclegi, Szkolenia. Osoba wybiera kategorię przy dodawaniu wydatku, a budżety liczą
            się według kategorii.
          </p>
        </div>

        <form onSubmit={(event) => void handleAdd(event)} className="flex flex-wrap items-end gap-2">
          <div className="min-w-56 flex-1">
            <TextField
              label="Nowa kategoria"
              placeholder="Np. Paliwo"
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
                  <Button
                    variant="ghost"
                    size="xs"
                    icon={<Power aria-hidden />}
                    disabled={working}
                    aria-label={`${category.active ? "Wyłącz" : "Włącz"} kategorię ${category.name}`}
                    onClick={() =>
                      void run(
                        () => client.categories.update(category.id, { active: !category.active }),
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
              () => client.categories.update(category.id, { name: value.trim() }),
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
            ? `„${toDelete.name}” zniknie z listy. Kategorii użytej w wydatkach nie da się usunąć: wtedy ją wyłącz.`
            : ""
        }
        confirmLabel="Usuń"
        danger
        onConfirm={() => {
          const category = toDelete;
          setToDelete(null);
          if (category) {
            void run(
              () => client.categories.delete(category.id),
              `Usunięto „${category.name}”.`,
              "Nie udało się usunąć kategorii.",
            );
          }
        }}
      />
    </div>
  );
}
