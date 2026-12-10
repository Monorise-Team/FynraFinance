import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { setIncomeExchangeRate } from "@/server/incomes-service";

export const dynamic = "force-dynamic";

export const PUT = route<{ id: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  return setIncomeExchangeRate(caller, id, await readJson(request));
});
