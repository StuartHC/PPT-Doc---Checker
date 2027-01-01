import { getIdentity, type VerifiedIdentity } from "../../cursor/identity";

export type Viewer = {
  stage: "production" | "preview";
  sub: string;
  name: string;
  simulated: boolean;
};

export async function requireViewer(request: Request): Promise<Viewer | Response> {
  const identity = await getIdentity(request);
  if (identity.verified) {
    return {
      stage: identity.stage,
      sub: identity.sub,
      name: viewerName(identity),
      simulated: identity.simulated,
    };
  }
  if (identity.reason === "missing_header") {
    return { stage: "production", sub: "public", name: "Visitor", simulated: false };
  }
  return json({ error: "unauthorized", reason: identity.reason }, 401);
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
}

export function refuseCrossSite(request: Request): Response | null {
  if (request.method === "GET" || request.method === "HEAD") return null;
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return json({ error: "This request was blocked." }, 403);
  }
  return null;
}

export function viewerName(identity: VerifiedIdentity | Viewer): string {
  if ("kind" in identity && identity.kind === "key") return identity.name || "API key";
  if ("kind" in identity) return identity.name || identity.email || "Staff";
  return identity.name || "Staff";
}
