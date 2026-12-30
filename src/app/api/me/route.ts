import { json, requireViewer, viewerName } from "@/lib/auth";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const hosted = Boolean(process.env.CURSOR_APP_ID?.trim());
  return json({
    name: viewerName(identity),
    simulated: identity.simulated && !hosted,
    hosted,
  });
}
