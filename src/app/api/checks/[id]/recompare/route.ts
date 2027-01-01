import { json, refuseCrossSite, requireViewer } from "@/lib/auth";
import { recompareStored } from "@/lib/store";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  try {
    const result = await recompareStored(id, identity.stage, identity.sub);
    return json({ result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not compare the stored readings.";
    return json({ error: message }, 500);
  }
}
