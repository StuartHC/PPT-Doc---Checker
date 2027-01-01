import { json, refuseCrossSite, requireViewer } from "@/lib/auth";
import { completeUpload } from "@/lib/store";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; sessionId: string }> },
) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id, sessionId } = await context.params;
  try {
    const document = await completeUpload({ checkId: id, stage: identity.stage, sessionId, ownerSub: identity.sub });
    return json({ document }, 201);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not finish that upload.";
    const duplicate = message === "This file is already saved.";
    return json({ error: message, duplicate }, duplicate ? 409 : 400);
  }
}
