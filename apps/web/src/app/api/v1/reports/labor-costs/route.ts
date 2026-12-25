import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getLaborCostReport } from "@/server/labor-cost-report";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return getLaborCostReport(caller, request.nextUrl.searchParams);
});
