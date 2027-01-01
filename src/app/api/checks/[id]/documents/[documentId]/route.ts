import { json, refuseCrossSite, requireViewer } from "@/lib/auth";
import { deleteDocument } from "@/lib/store";

export const runtime = "nodejs";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; documentId: string }> },
) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id, documentId } = await context.params;
  await deleteDocument(id, documentId, identity.stage, identity.sub);
  return json({ ok: true });
}
