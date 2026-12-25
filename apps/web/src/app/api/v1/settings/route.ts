import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { getCompanySettings, updateCompanySettings } from "@/server/settings-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return getCompanySettings(caller);
});

export const PATCH = route(async ({ request }) => {
  const caller = await requireUser(request);
  return updateCompanySettings(caller, await readJson(request));
});
