import { json, refuseCrossSite, requireViewer } from "@/lib/auth";
import { HOST_BODY_LIMIT_BYTES, UPLOAD_CHUNK_BYTES } from "@/lib/limits";
import { saveUploadChunk } from "@/lib/store";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string; sessionId: string; index: string }> },
) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id, sessionId, index } = await context.params;
  const bytes = Buffer.from(await request.arrayBuffer());
  if (bytes.length > UPLOAD_CHUNK_BYTES || bytes.length >= HOST_BODY_LIMIT_BYTES) {
    return json({ error: "That upload part is too large." }, 413);
  }
  try {
    await saveUploadChunk({
      checkId: id,
      stage: identity.stage,
      sessionId,
      index: Number(index),
      bytes,
      ownerSub: identity.sub,
    });
    return json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not save that upload part.";
    return json({ error: message }, 400);
  }
}
