import { readJson, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { createIncomeCategory, listIncomeCategories } from "@/server/incomes-service";

export const dynamic = "force-dynamic";

export const GET = route(async ({ request }) => {
  const caller = await requireUser(request);
  return listIncomeCategories(caller, request.nextUrl.searchParams);
});

export const POST = route(
  async ({ request }) => {
    const caller = await requireUser(request);
    return createIncomeCategory(caller, await readJson(request));
  },
  { status: 201 },
);
