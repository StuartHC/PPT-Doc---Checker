import { json, refuseCrossSite, requireViewer, viewerName } from "@/lib/auth";
import { confirmMasterRecord } from "@/lib/store";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  try {
    const record = await confirmMasterRecord(id, identity.stage, viewerName(identity), identity.sub);
    return json({ record });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not confirm the passport record.";
    return json({ error: message }, message === "Check not found." ? 404 : 400);
  }
}
