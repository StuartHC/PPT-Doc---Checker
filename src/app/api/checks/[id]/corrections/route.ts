import { json, refuseCrossSite, requireViewer, viewerName } from "@/lib/auth";
import { runCompare, saveCorrection } from "@/lib/store";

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
    value?: string;
    reason?: string;
  } | null;
  if (!body?.documentId || !body.fieldPath || body.value == null) {
    return json({ error: "Enter the corrected value." }, 400);
  }
  await saveCorrection({
    checkId: id,
    stage: identity.stage,
    documentId: body.documentId,
    fieldPath: body.fieldPath,
    value: body.value.trim(),
    name: viewerName(identity),
    ownerSub: identity.sub,
    reason: body.reason,
  });
  const result = await runCompare(id, identity.stage, identity.sub);
  return json({ result });
}
