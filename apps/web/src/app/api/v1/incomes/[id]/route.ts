import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { deleteIncome, getIncome, updateIncome } from "@/server/incomes-service";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  return getIncome(caller, id);
});

export const PATCH = route<{ id: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  return updateIncome(caller, id, await readJson(request));
});

export const DELETE = route<{ id: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const id = parseUuidParam(params.id, "id");
    await deleteIncome(caller, id);
  },
  { status: 204 },
);
