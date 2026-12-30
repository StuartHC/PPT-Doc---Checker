import { json, refuseCrossSite, requireViewer, viewerName } from "@/lib/auth";
import { createCheck, listChecks } from "@/lib/store";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const checks = await listChecks(identity.stage);
  return json({ checks });
}

export async function POST(request: Request) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const body = await request.json().catch(() => null) as { title?: string; destination?: string } | null;
  const title = body?.title?.trim() ?? "";
  if (!title) return json({ error: "Enter the pet name or the air waybill number." }, 400);
  const destination = (body?.destination || "AE").trim().toUpperCase();
  const check = await createCheck({
    stage: identity.stage,
    title,
    destination,
    sub: identity.sub,
    name: viewerName(identity),
  });
  return json({ check }, 201);
}
