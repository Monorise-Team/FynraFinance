import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { deleteExpenseCategory, updateExpenseCategory } from "@/server/expenses-service";

export const dynamic = "force-dynamic";

export const PATCH = route<{ id: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  return updateExpenseCategory(caller, id, await readJson(request));
});

export const DELETE = route<{ id: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const id = parseUuidParam(params.id, "id");
    await deleteExpenseCategory(caller, id);
  },
  { status: 204 },
);
