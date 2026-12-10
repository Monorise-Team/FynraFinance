import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getInboxSummary } from "@/server/inbox-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return getInboxSummary(caller);
});
