import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { uploadIncomeDocument } from "@/server/incomes-service";

export const dynamic = "force-dynamic";

export const POST = route<{ id: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const id = parseUuidParam(params.id, "id");
    return uploadIncomeDocument(caller, id, request);
  },
  { status: 201 },
);
