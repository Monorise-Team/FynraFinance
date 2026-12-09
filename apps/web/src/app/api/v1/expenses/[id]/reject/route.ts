import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { rejectExpense } from "@/server/expenses-service";

export const dynamic = "force-dynamic";

export const POST = route<{ id: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  return rejectExpense(caller, id, await readJson(request));
});
