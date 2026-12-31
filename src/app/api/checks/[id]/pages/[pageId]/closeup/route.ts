import { requireViewer } from "@/lib/auth";
import { displayTurn, pickCloseupRegion } from "@/lib/closeup";
import { renderCloseup } from "@/lib/pages";
import { getCheck, getPageImage, listPages } from "@/lib/store";
import type { PageRead } from "@/lib/types";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; pageId: string }> },
) {
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id, pageId } = await context.params;
  const check = await getCheck(id, identity.stage);
  if (!check) return new Response("Not found", { status: 404 });
  const image = await getPageImage(pageId, id);
  if (!image) return new Response("Not found", { status: 404 });
  const url = new URL(request.url);
  const field = url.searchParams.get("field") ?? "";
  const pages = await listPages(id);
  const page = pages.find((item) => item.id === pageId);
  const read = page?.extraction_json as PageRead | null;
  const region = pickCloseupRegion(read?.regions, field, url.searchParams.get("date"));
  const turn = displayTurn(page?.read_rotation, read);
  const shown = await renderCloseup(image, region, turn);
  return new Response(new Uint8Array(shown), {
    headers: { "content-type": "image/jpeg", "cache-control": "private, no-store" },
  });
}
