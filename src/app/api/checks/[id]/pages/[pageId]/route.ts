import { requireViewer } from "@/lib/auth";
import { displayTurn } from "@/lib/closeup";
import { sql } from "@/lib/db";
import { chooseRotation } from "@/lib/orient";
import { rotateJpeg } from "@/lib/pages";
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
  const check = await getCheck(id, identity.stage, identity.sub);
  if (!check) return new Response("Not found", { status: 404 });
  const image = await getPageImage(pageId, id);
  if (!image) return new Response("Not found", { status: 404 });
  const pages = await listPages(id);
  const page = pages.find((item) => item.id === pageId);
  let turn = displayTurn(page?.read_rotation, page?.extraction_json as PageRead | null);
  if (page && !page.orient_done && !page.extraction_json) {
    const chosen = await chooseRotation(image, page.text_layer);
    turn = chosen.rotateNeeded;
    await sql(`update pages set read_rotation = $2, orient_done = true where id = $1`, [page.id, turn]);
  }
  const shown = turn ? await rotateJpeg(image, turn) : image;
  return new Response(new Uint8Array(shown), {
    headers: {
      "content-type": "image/jpeg",
      "cache-control": "private, no-store",
    },
  });
}
