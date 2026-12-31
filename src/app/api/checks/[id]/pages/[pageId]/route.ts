import { requireViewer } from "@/lib/auth";
import { rotateJpeg } from "@/lib/pages";
import { getCheck, getPageImage, listPages } from "@/lib/store";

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
  const pages = await listPages(id);
  const page = pages.find((item) => item.id === pageId);
  const turn = page?.read_rotation === 90 || page?.read_rotation === 180 || page?.read_rotation === 270 ? page.read_rotation : 0;
  const shown = turn ? await rotateJpeg(image, turn) : image;
  return new Response(new Uint8Array(shown), {
    headers: {
      "content-type": "image/jpeg",
      "cache-control": "private, no-store",
    },
  });
}
