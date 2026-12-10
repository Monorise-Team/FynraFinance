import { parseUuidParam, route } from "@/server/api";
import { requireUser } from "@/server/auth";
import { deleteIncomeDocument, downloadIncomeDocument } from "@/server/incomes-service";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string; documentId: string }>(async ({ request, params }) => {
  const caller = await requireUser(request);
  const id = parseUuidParam(params.id, "id");
  const documentId = parseUuidParam(params.documentId, "documentId");
  return downloadIncomeDocument(caller, id, documentId, request);
});

export const DELETE = route<{ id: string; documentId: string }>(
  async ({ request, params }) => {
    const caller = await requireUser(request);
    const id = parseUuidParam(params.id, "id");
    const documentId = parseUuidParam(params.documentId, "documentId");
    await deleteIncomeDocument(caller, id, documentId);
  },
  { status: 204 },
);
