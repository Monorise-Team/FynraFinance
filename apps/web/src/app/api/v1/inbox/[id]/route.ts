import { parseUuidParam, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { updateInboxItem } from "@/server/inbox-service";

export const dynamic = "force-dynamic";

export const PATCH = route<{ id: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  return updateInboxItem(caller, id, await readJson(request));
});
