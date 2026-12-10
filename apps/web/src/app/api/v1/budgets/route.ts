import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { createBudgets, listBudgets } from "@/server/budgets-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return listBudgets(caller, request.nextUrl.searchParams);
});

export const POST = route(
  async ({ request }) => {
    const caller = await requireUser(request);
    return createBudgets(caller, await readJson(request));
  },
  { status: 201 },
);
