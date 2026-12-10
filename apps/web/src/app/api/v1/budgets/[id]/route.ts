import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { deleteBudget, getBudget, updateBudget } from "@/server/budgets-service";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  return getBudget(caller, id);
});

export const PATCH = route<{ id: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  return updateBudget(caller, id, await readJson(request));
});

export const DELETE = route<{ id: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const id = parseUuidParam(params.id, "id");
    await deleteBudget(caller, id);
  },
  { status: 204 },
);
