import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { exportAccountingMonth } from "@/server/exports-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return exportAccountingMonth(caller, request.nextUrl.searchParams);
});
