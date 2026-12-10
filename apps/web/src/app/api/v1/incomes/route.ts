import { paginated, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { createIncome, listIncomes } from "@/server/incomes-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  const page = await listIncomes(caller, request.nextUrl.searchParams);
  return paginated(page.items, page.nextCursor);
});

export const POST = route(
  async ({ request }) => {
    const caller = await requireUser(request);
    return createIncome(caller, await readJson(request));
  },
  { status: 201 },
);
