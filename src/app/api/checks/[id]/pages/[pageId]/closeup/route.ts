import { requireViewer } from "@/lib/auth";
import { cropEnlarge, halfPage, rotateJpeg } from "@/lib/pages";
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
  const needle = field.toLowerCase();
  const region = read?.regions?.find((item) => {
    const name = item.field.toLowerCase();
    return name === needle || needle.includes(name) || name.includes(needle.split(" ").slice(-1)[0] ?? needle);
  });
  const reliable = field !== "owner" && !page?.spread && region && region.w > 0.04 && region.h > 0.02 && region.w < 0.9 && region.h < 0.9;
  const cropped = reliable
    ? await cropEnlarge(image, region)
    : await cropEnlarge(image, { x: 0, y: 0, w: 1, h: 1 });
  const reported = read?.rotateNeeded;
  const turn = page?.read_rotation === 90 || page?.read_rotation === 180 || page?.read_rotation === 270
    ? page.read_rotation
    : reported === 90 || reported === 180 || reported === 270 ? reported : 0;
  const shown = turn ? await rotateJpeg(cropped, turn) : cropped;
  void halfPage;
  return new Response(new Uint8Array(shown), {
    headers: { "content-type": "image/jpeg", "cache-control": "private, no-store" },
  });
}
