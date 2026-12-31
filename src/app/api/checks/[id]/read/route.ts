import { sql } from "@/lib/db";
import { json, refuseCrossSite, requireViewer } from "@/lib/auth";
import { getCheck, readNextPage } from "@/lib/store";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  const check = await getCheck(id, identity.stage);
  if (!check) return json({ error: "Check not found." }, 404);
  const body = await request.json().catch(() => ({})) as { retry?: boolean; pageId?: string; reread?: boolean };
  if (body.reread) {
    await sql(
      `update pages set read_status = 'pending', error = null, read_started_at = null, deferred_id = null, deferred_id_b = null,
              split_top_json = null, read_fallback = null, extraction_json = null, verify_json = null, verify_id = null,
              image_upright = null, read_rotation = 0, read_phase = null, reader_calls = 0, spread = false, first_json = null, second_json = null, third_json = null,
              read_attempt = 0, read_duration_ms = null, read_http_status = null, read_error_type = null,
              read_model = null, read_effort = null, read_prompt_tokens = null, read_completion_tokens = null
       where check_id = $1`,
      [id],
    );
    await sql(
      `update documents set read_status = 'pending', extraction_json = null, error = null where check_id = $1`,
      [id],
    );
    await sql(
      `update checks set result_json = null, outcome = null, status = 'reading', cross_verify_json = null, reader_calls = 0, updated_at = now() where id = $1`,
      [id],
    );
  }
  if (body.retry && body.pageId) {
    await sql(
      `update pages set read_status = 'pending', error = null, read_started_at = null, deferred_id = null
       where check_id = $1 and id = $2 and read_status = 'error'`,
      [id, body.pageId],
    );
  } else if (body.retry) {
    await sql(
      `update pages set read_status = 'pending', error = null, read_started_at = null, deferred_id = null
       where check_id = $1 and read_status = 'error'`,
      [id],
    );
  }
  try {
    const result = await readNextPage(id, identity.stage, body.pageId);
    return json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the next page.";
    return json({ error: message }, 500);
  }
}
