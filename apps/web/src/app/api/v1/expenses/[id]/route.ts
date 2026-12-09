import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { deleteExpense, getExpense, updateExpense } from "@/server/expenses-service";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  return getExpense(caller, id);
});

export const PATCH = route<{ id: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  return updateExpense(caller, id, await readJson(request));
});

export const DELETE = route<{ id: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const id = parseUuidParam(params.id, "id");
    await deleteExpense(caller, id);
  },
  { status: 204 },
);
