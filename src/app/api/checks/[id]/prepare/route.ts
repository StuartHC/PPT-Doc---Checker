import { json, refuseCrossSite, requireViewer } from "@/lib/auth";
import { prepareNextPage } from "@/lib/store";
import { logEvent, safeError } from "@/lib/log";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  const started = Date.now();
  try {
    const result = await prepareNextPage(id, identity.stage, identity.sub);
    return json(result);
  } catch (error) {
    logEvent("prepare_page", {
      status: "error",
      durationMs: Date.now() - started,
      modelError: safeError(error),
    });
    const message = error instanceof Error ? error.message : "Could not prepare that page.";
    return json({ error: message }, 500);
  }
}
