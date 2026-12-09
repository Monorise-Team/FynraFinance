import { route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { listUnitsDirectory } from "@/server/expenses-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return listUnitsDirectory(caller);
});
