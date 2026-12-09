import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { uploadExpenseDocument } from "@/server/expenses-service";

export const dynamic = "force-dynamic";

export const POST = route<{ id: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const id = parseUuidParam(params.id, "id");
    return uploadExpenseDocument(caller, id, request);
  },
  { status: 201 },
);
