import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getReportSummaryCsv } from "@/server/reports-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return getReportSummaryCsv(caller, request.nextUrl.searchParams);
});
