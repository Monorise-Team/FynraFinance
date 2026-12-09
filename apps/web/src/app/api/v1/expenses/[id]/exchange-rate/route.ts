import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { setExpenseExchangeRate } from "@/server/expenses-service";

export const dynamic = "force-dynamic";

export const PUT = route<{ id: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  return setExpenseExchangeRate(caller, id, await readJson(request));
});
