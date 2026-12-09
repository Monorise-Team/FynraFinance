import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { createExpenseCategory, listExpenseCategories } from "@/server/expenses-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return listExpenseCategories(caller, request.nextUrl.searchParams);
});

export const POST = route(
  async ({ request }) => {
    const caller = await requireUser(request);
    return createExpenseCategory(caller, await readJson(request));
  },
  { status: 201 },
);
