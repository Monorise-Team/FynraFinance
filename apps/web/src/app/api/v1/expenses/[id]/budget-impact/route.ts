import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getExpenseBudgetImpact } from "@/server/budgets-service";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  return getExpenseBudgetImpact(caller, id);
});
