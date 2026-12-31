import { requireViewer } from "@/lib/auth";
import { displayTurn, locateRabiesRow, pickCloseupRegion } from "@/lib/closeup";
import { renderCloseup } from "@/lib/pages";
import { getCheck, getPageImage, listDocuments, listPages } from "@/lib/store";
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
  const date = url.searchParams.get("date");
  const pages = await listPages(id);
  const page = pages.find((item) => item.id === pageId);
  const read = page?.extraction_json as PageRead | null;
  const documents = await listDocuments(id);
  const role = documents.find((item) => item.id === page?.document_id)?.role ?? null;
  let region = pickCloseupRegion(read?.regions, field, date, role);
  const rabiesRows = read?.pets?.flatMap((pet) => pet.rabies).filter((row) => row.dateGiven) ?? [];
  if (!region && date && /valid until/i.test(field)) {
    region = await locateRabiesRow(image, date, role);
  }
  if (!region && rabiesRows.length <= 1) {
    region = pickCloseupRegion(read?.regions, field, null, role);
  }
  const turn = displayTurn(page?.read_rotation, read);
  const shown = await renderCloseup(image, region, turn);
  return new Response(new Uint8Array(shown), {
    headers: { "content-type": "image/jpeg", "cache-control": "private, no-store" },
  });
}
