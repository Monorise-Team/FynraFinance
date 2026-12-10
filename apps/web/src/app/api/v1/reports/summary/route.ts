import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getReportSummary } from "@/server/reports-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return getReportSummary(caller, request.nextUrl.searchParams);
});
