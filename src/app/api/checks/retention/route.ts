import { json, refuseCrossSite, requireViewer } from "@/lib/auth";
import { RETENTION_DAYS } from "@/lib/limits";
import { deleteExpiredChecks } from "@/lib/store";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const body = await request.json().catch(() => null) as { confirm?: boolean } | null;
  if (body?.confirm !== true) return json({ error: "Confirm deletion of checks older than the retention period." }, 400);
  const deleted = await deleteExpiredChecks(identity.stage, identity.sub, RETENTION_DAYS);
  return json({ deleted, retentionDays: RETENTION_DAYS });
}
