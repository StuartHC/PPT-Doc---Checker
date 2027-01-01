import { json, refuseCrossSite, requireViewer } from "@/lib/auth";
import { isRole, startUpload } from "@/lib/store";
import type { DocRole } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  const body = await request.json().catch(() => null) as {
    role?: string;
    filename?: string;
    mime?: string;
    byteSize?: number;
    sha256?: string;
    replace?: boolean;
  } | null;
  const role = String(body?.role ?? "");
  if (!isRole(role)) return json({ error: "Choose which document this is." }, 400);
  try {
    const started = await startUpload({
      checkId: id,
      stage: identity.stage,
      role: role as DocRole,
      filename: body?.filename?.trim() || "photo.jpg",
      mime: body?.mime || "application/octet-stream",
      byteSize: Number(body?.byteSize ?? 0),
      sha256: body?.sha256,
      replace: Boolean(body?.replace),
      ownerSub: identity.sub,
    });
    if (started.duplicate) {
      return json({
        duplicate: true,
        document: started.duplicate,
        error: "This file is already saved.",
      }, 409);
    }
    return json(started, 201);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not start that upload.";
    return json({ error: message }, 400);
  }
}
