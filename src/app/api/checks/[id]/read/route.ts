import { sql } from "@/lib/db";
import { json, refuseCrossSite, requireViewer } from "@/lib/auth";
import { logEvent, safeError } from "@/lib/log";
import { CHECK_READER_CALL_LIMIT } from "@/lib/limits";
import { applyReadScope, getCheck, readNextPage, readerCallsUsed } from "@/lib/store";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  const routeStarted = Date.now();
  const check = await getCheck(id, identity.stage, identity.sub);
  if (!check) return json({ error: "Check not found." }, 404);
  const body = await request.json().catch(() => ({})) as { retry?: boolean; pageId?: string; reread?: boolean; route504?: number | boolean };
  const route504s = body.route504 === true ? 1 : Math.max(0, Math.min(50, Number(body.route504 ?? 0) || 0));
  if (route504s > 0) {
    await sql(`update checks set route_504s = coalesce(route_504s, 0) + $2 where id = $1`, [id, route504s]);
  }
  if (body.reread) {
    if (await readerCallsUsed(id) >= CHECK_READER_CALL_LIMIT) {
      return json({ error: "This check has used its reader allowance." }, 429);
    }
    await sql(
      `update pages set read_status = 'pending', error = null, read_started_at = null, deferred_id = null, deferred_id_b = null,
              split_top_json = null, read_fallback = null, extraction_json = null, verify_json = null, verify_id = null,
              image_upright = null, read_rotation = 0, read_phase = null, reader_calls = 0, spread = false, first_json = null, second_json = null, third_json = null,
              read_attempt = 0, read_duration_ms = null, read_http_status = null, read_error_type = null,
              read_model = null, read_effort = null, read_prompt_tokens = null, read_completion_tokens = null,
              attempt_log = '[]'::jsonb, read_started_ms = null, read_seconds = null
       where check_id = $1`,
      [id],
    );
    await sql(
      `update pages set read_status = 'hold'
       where check_id = $1 and document_id in (select id from documents where check_id = $1 and role = 'passport')`,
      [id],
    );
    await sql(`update checks set route_504s = 0 where id = $1`, [id]);
    await sql(
      `update documents set read_status = 'pending', extraction_json = null, error = null where check_id = $1`,
      [id],
    );
    await sql(
      `update checks set result_json = null, outcome = null, status = 'reading', cross_verify_json = null, updated_at = now() where id = $1`,
      [id],
    );
    await applyReadScope(id, identity.stage, identity.sub);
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
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const beat = setInterval(() => controller.enqueue(encoder.encode(" ")), 4000);
      try {
        const result = await readNextPage(id, identity.stage, body.pageId, identity.sub);
        const durationMs = Date.now() - routeStarted;
        logEvent("read_route", {
          durationMs,
          done: result.done,
          waiting: Boolean(result.waiting),
          pagesDone: result.pagesDone ?? 0,
          pagesTotal: result.pagesTotal ?? 0,
        });
        controller.enqueue(encoder.encode(JSON.stringify({ ...result, routeMs: durationMs })));
      } catch (error) {
        logEvent("read_route", {
          status: "error",
          durationMs: Date.now() - routeStarted,
          modelError: safeError(error),
        });
        const message = error instanceof Error ? error.message : "Could not read the next page.";
        controller.enqueue(encoder.encode(JSON.stringify({ error: message })));
      } finally {
        clearInterval(beat);
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/json", "cache-control": "private, no-store" } });
}
