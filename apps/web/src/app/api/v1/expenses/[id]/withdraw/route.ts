import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { withdrawExpense } from "@/server/expenses-service";

export const dynamic = "force-dynamic";

export const POST = route<{ id: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  return withdrawExpense(caller, id);
});
