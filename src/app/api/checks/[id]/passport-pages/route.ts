import { json, refuseCrossSite, requireViewer } from "@/lib/auth";
import { confirmPassportPages } from "@/lib/store";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  const body = await request.json().catch(() => ({})) as { pageIds?: unknown };
  const pageIds = Array.isArray(body.pageIds) ? body.pageIds.filter((item): item is string => typeof item === "string") : [];
  try {
    await confirmPassportPages(id, identity.stage, pageIds, identity.sub);
    return json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not save the passport pages.";
    return json({ error: message }, 400);
  }
}
