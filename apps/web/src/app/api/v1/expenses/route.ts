import { paginated, readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { createExpense, listExpenses } from "@/server/expenses-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  const page = await listExpenses(caller, request.nextUrl.searchParams);
  return paginated(page.items, page.nextCursor);
});

export const POST = route(
  async ({ request }) => {
    const caller = await requireUser(request);
    return createExpense(caller, await readJson(request));
  },
  { status: 201 },
);
