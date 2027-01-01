import { json, refuseCrossSite, requireViewer, viewerName } from "@/lib/auth";
import { approveCheck } from "@/lib/store";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  try {
    const check = await approveCheck(id, identity.stage, viewerName(identity), identity.sub);
    return json({ check });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not approve this check.";
    return json({ error: message }, message === "Check not found." ? 404 : 400);
  }
}
