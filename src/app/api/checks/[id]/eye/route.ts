import { json, refuseCrossSite, requireViewer, viewerName } from "@/lib/auth";
import { runCompare, saveEyeConfirmation } from "@/lib/store";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  const body = await request.json().catch(() => null) as {
    documentId?: string;
    fieldPath?: string;
    field?: string;
    paper?: string;
    value?: string;
  } | null;
  if (!body?.documentId || !body.fieldPath || !body.value?.trim() || !body.paper) {
    return json({ error: "Choose the value you can see." }, 400);
  }
  await saveEyeConfirmation({
    checkId: id,
    stage: identity.stage,
    documentId: body.documentId,
    fieldPath: body.fieldPath,
    field: body.field || body.fieldPath,
    paper: body.paper,
    value: body.value.trim(),
    name: viewerName(identity),
    ownerSub: identity.sub,
  });
  const result = await runCompare(id, identity.stage, identity.sub);
  return json({ result });
}
