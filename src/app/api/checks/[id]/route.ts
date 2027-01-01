import { json, refuseCrossSite, requireViewer } from "@/lib/auth";
import { checkDetail, deleteCheck } from "@/lib/store";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  const detail = await checkDetail(id, identity.stage, identity.sub);
  if (!detail) return json({ error: "Check not found." }, 404);
  return json(detail);
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  const deleted = await deleteCheck(id, identity.stage, identity.sub);
  if (!deleted) return json({ error: "Check not found." }, 404);
  return json({ ok: true });
}
