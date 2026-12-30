import { randomUUID } from "node:crypto";
import { sql } from "./db";
import { compareShipment } from "./compare";
import { anexoFromPages, applyCorrections, extractionFromPages } from "./extract";
import { MAX_FILE_BYTES, READ_PARALLEL, READ_REQUEST_BUDGET_MS, UPLOAD_CHUNK_BYTES } from "./limits";
import { logEvent, safeError } from "./log";
import { countUploadPages, cropEnlarge, renderUploadPage, rotateJpeg, splitJpegHalves } from "./pages";
import { betterPage, fallbackAfterTimeout, pageNeedsAnotherLook, pollDeferredCropRead, pollDeferredRead, readerEffort, readerModel, startDeferredCropRead, startDeferredRead, usableRead } from "./reader";
import { yearFromExecution } from "./normalize";
import { pageFromText } from "./text-extract";
import type { CheckResult, DocExtraction, DocRole, PageRead } from "./types";
import { cropsForPage, fieldsNeedingThirdRead, impossibleDateFields, markUnread, needsVerify, reconcilePage } from "./verify";
import { assembleChunks, expectedChunkCount, sha256Hex } from "./upload-chunks";

export interface CheckRow {
  id: string;
  stage: string;
  title: string;
  destination: string;
  status: string;
  outcome: string | null;
  created_by_sub: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  result_json: CheckResult | null;
}

export interface DocumentRow {
  id: string;
  check_id: string;
  role: DocRole;
  filename: string;
  mime: string;
  byte_size: number;
  read_status: string;
  extraction_json: DocExtraction | null;
  error: string | null;
  content_sha256: string | null;
  page_count: number | null;
}

export interface PageRow {
  id: string;
  document_id: string;
  check_id: string;
  page_number: number;
  width: number;
  height: number;
  read_status: string;
  extraction_json: PageRead | null;
  error: string | null;
  text_layer: string | null;
  read_attempt: number;
  read_model: string | null;
  read_duration_ms: number | null;
  read_http_status: number | null;
  read_error_type: string | null;
}

const ROLES: DocRole[] = ["passport", "cvs", "awb", "permit", "other", "export_certificate", "anexo_c"];

export function isRole(value: string): value is DocRole {
  return ROLES.includes(value as DocRole);
}

export async function listChecks(stage: string): Promise<CheckRow[]> {
  return sql<CheckRow>(
    `select id, stage, title, destination, status, outcome, created_by_sub, created_by_name,
            created_at::text, updated_at::text, result_json
     from checks where stage = $1 order by updated_at desc`,
    [stage],
  );
}

export async function getCheck(id: string, stage: string): Promise<CheckRow | null> {
  const rows = await sql<CheckRow>(
    `select id, stage, title, destination, status, outcome, created_by_sub, created_by_name,
            created_at::text, updated_at::text, result_json
     from checks where id = $1 and stage = $2`,
    [id, stage],
  );
  return rows[0] ?? null;
}

export async function createCheck(input: {
  stage: string;
  title: string;
  destination: string;
  sub: string;
  name: string;
}): Promise<CheckRow> {
  const id = randomUUID();
  await sql(
    `insert into checks (id, stage, title, destination, status, created_by_sub, created_by_name)
     values ($1, $2, $3, $4, 'draft', $5, $6)`,
    [id, input.stage, input.title, input.destination, input.sub, input.name],
  );
  const row = await getCheck(id, input.stage);
  if (!row) throw new Error("Could not create the check.");
  return row;
}

export async function deleteCheck(id: string, stage: string): Promise<boolean> {
  const rows = await sql<{ id: string }>(
    `delete from checks where id = $1 and stage = $2 returning id`,
    [id, stage],
  );
  return rows.length > 0;
}

export async function listDocuments(checkId: string): Promise<DocumentRow[]> {
  return sql<DocumentRow>(
    `select id, check_id, role, filename, mime, byte_size, read_status, extraction_json, error, content_sha256, page_count
     from documents where check_id = $1 order by created_at`,
    [checkId],
  );
}

export async function listPages(checkId: string): Promise<PageRow[]> {
  return sql<PageRow>(
    `select id, document_id, check_id, page_number, width, height, read_status, extraction_json, error, text_layer,
            read_attempt, read_model, read_duration_ms, read_http_status, read_error_type,
            read_effort, read_fallback, read_prompt_tokens, read_completion_tokens
     from pages where check_id = $1 order by document_id, page_number`,
    [checkId],
  );
}

export async function getPageImage(pageId: string, checkId: string): Promise<Buffer | null> {
  const rows = await sql<{ image_jpeg: Buffer | Uint8Array }>(
    `select image_jpeg from pages where id = $1 and check_id = $2`,
    [pageId, checkId],
  );
  const image = rows[0]?.image_jpeg;
  if (!image) return null;
  return Buffer.isBuffer(image) ? image : Buffer.from(image);
}

export async function addDocument(input: {
  checkId: string;
  stage: string;
  role: DocRole;
  filename: string;
  mime: string;
  bytes: Buffer;
}): Promise<DocumentRow> {
  const check = await getCheck(input.checkId, input.stage);
  if (!check) throw new Error("Check not found.");
  if (input.bytes.length > MAX_FILE_BYTES) throw new Error("That file is larger than 40 MB.");
  const hash = sha256Hex(input.bytes);
  const duplicate = await findDuplicate(input.checkId, input.role, hash);
  if (duplicate) {
    const error = new Error("This file is already saved.");
    (error as Error & { duplicateId?: string }).duplicateId = duplicate.id;
    throw error;
  }
  const pageCount = await countUploadPages(input.bytes, input.mime, input.filename);
  const documentId = randomUUID();
  await sql(
    `insert into documents (id, check_id, role, filename, mime, byte_size, content, read_status, content_sha256, page_count)
     values ($1, $2, $3, $4, $5, $6, $7, 'preparing', $8, $9)`,
    [documentId, input.checkId, input.role, input.filename, input.mime || "application/octet-stream", input.bytes.length, input.bytes, hash, pageCount],
  );
  await touch(input.checkId, "reading");
  const docs = await listDocuments(input.checkId);
  const created = docs.find((doc) => doc.id === documentId);
  if (!created) throw new Error("Could not save the upload.");
  return created;
}

export async function findDuplicate(checkId: string, role: DocRole, hash: string): Promise<DocumentRow | null> {
  const rows = await sql<DocumentRow>(
    `select id, check_id, role, filename, mime, byte_size, read_status, extraction_json, error, content_sha256, page_count
     from documents where check_id = $1 and role = $2 and content_sha256 = $3
     limit 1`,
    [checkId, role, hash],
  );
  return rows[0] ?? null;
}

export async function startUpload(input: {
  checkId: string;
  stage: string;
  role: DocRole;
  filename: string;
  mime: string;
  byteSize: number;
  sha256?: string;
  replace?: boolean;
}): Promise<{ sessionId: string; chunkSize: number; chunkCount: number; duplicate?: DocumentRow }> {
  const check = await getCheck(input.checkId, input.stage);
  if (!check) throw new Error("Check not found.");
  if (input.byteSize <= 0) throw new Error("That file is empty.");
  if (input.byteSize > MAX_FILE_BYTES) throw new Error("That file is larger than 40 MB.");
  if (input.sha256) {
    const duplicate = await findDuplicate(input.checkId, input.role, input.sha256);
    if (duplicate && !input.replace) return { sessionId: "", chunkSize: UPLOAD_CHUNK_BYTES, chunkCount: 0, duplicate };
  }
  if (input.replace) {
    const existing = (await listDocuments(input.checkId)).filter((doc) => doc.role === input.role);
    for (const doc of existing) await deleteDocument(input.checkId, doc.id, input.stage);
  }
  const sessionId = randomUUID();
  const chunks = expectedChunkCount(input.byteSize);
  await sql(
    `insert into upload_sessions (id, check_id, role, filename, mime, byte_size, chunk_size, chunk_count, content_sha256, replace_existing, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'open')`,
    [sessionId, input.checkId, input.role, input.filename, input.mime || "application/octet-stream", input.byteSize, UPLOAD_CHUNK_BYTES, chunks, input.sha256 ?? null, Boolean(input.replace)],
  );
  return { sessionId, chunkSize: UPLOAD_CHUNK_BYTES, chunkCount: chunks };
}

export async function saveUploadChunk(input: {
  checkId: string;
  stage: string;
  sessionId: string;
  index: number;
  bytes: Buffer;
}): Promise<void> {
  const check = await getCheck(input.checkId, input.stage);
  if (!check) throw new Error("Check not found.");
  const sessions = await sql<{ id: string; chunk_count: number; chunk_size: number; byte_size: number; status: string }>(
    `select id, chunk_count, chunk_size, byte_size, status from upload_sessions where id = $1 and check_id = $2`,
    [input.sessionId, input.checkId],
  );
  const session = sessions[0];
  if (!session || session.status !== "open") throw new Error("That upload is no longer open.");
  if (input.index < 0 || input.index >= session.chunk_count) throw new Error("That upload part is not valid.");
  const last = input.index === session.chunk_count - 1;
  const expected = last ? session.byte_size - session.chunk_size * (session.chunk_count - 1) : session.chunk_size;
  if (input.bytes.length !== expected) throw new Error("That upload part has the wrong size.");
  await sql(
    `insert into upload_chunks (session_id, chunk_index, content)
     values ($1, $2, $3)
     on conflict (session_id, chunk_index) do update set content = excluded.content`,
    [input.sessionId, input.index, input.bytes],
  );
}

export async function completeUpload(input: {
  checkId: string;
  stage: string;
  sessionId: string;
}): Promise<DocumentRow> {
  const check = await getCheck(input.checkId, input.stage);
  if (!check) throw new Error("Check not found.");
  const sessions = await sql<{
    id: string;
    role: DocRole;
    filename: string;
    mime: string;
    byte_size: number;
    chunk_count: number;
    content_sha256: string | null;
    status: string;
  }>(
    `select id, role, filename, mime, byte_size, chunk_count, content_sha256, status
     from upload_sessions where id = $1 and check_id = $2`,
    [input.sessionId, input.checkId],
  );
  const session = sessions[0];
  if (!session) throw new Error("That upload was not found.");
  const chunks = await sql<{ chunk_index: number; content: Buffer | Uint8Array }>(
    `select chunk_index, content from upload_chunks where session_id = $1 order by chunk_index`,
    [input.sessionId],
  );
  const assembled = assembleChunks(
    chunks.map((chunk) => ({
      index: chunk.chunk_index,
      bytes: Buffer.isBuffer(chunk.content) ? chunk.content : Buffer.from(chunk.content),
    })),
    session.chunk_count,
    session.byte_size,
  );
  const hash = sha256Hex(assembled);
  if (session.content_sha256 && session.content_sha256 !== hash) throw new Error("The uploaded file did not arrive intact.");
  const document = await addDocument({
    checkId: input.checkId,
    stage: input.stage,
    role: session.role,
    filename: session.filename,
    mime: session.mime,
    bytes: assembled,
  });
  await sql(`update upload_sessions set status = 'complete' where id = $1`, [input.sessionId]);
  await sql(`delete from upload_chunks where session_id = $1`, [input.sessionId]);
  return document;
}

export async function prepareNextPage(checkId: string, stage: string): Promise<{
  done: boolean;
  documentId?: string;
  filename?: string;
  pageNumber?: number;
  pageCount?: number;
}> {
  const check = await getCheck(checkId, stage);
  if (!check) throw new Error("Check not found.");
  const docs = await listDocuments(checkId);
  for (const doc of docs) {
    const pages = await sql<{ n: string }>(
      `select count(*)::text as n from pages where document_id = $1`,
      [doc.id],
    );
    const have = Number(pages[0]?.n ?? 0);
    const need = doc.page_count ?? 0;
    if (need > 0 && have >= need) {
      if (doc.read_status === "preparing") {
        await sql(`update documents set read_status = 'pending' where id = $1`, [doc.id]);
      }
      continue;
    }
    const rows = await sql<{ content: Buffer | Uint8Array; mime: string; filename: string }>(
      `select content, mime, filename from documents where id = $1 and check_id = $2`,
      [doc.id, checkId],
    );
    const stored = rows[0];
    if (!stored) continue;
    const bytes = Buffer.isBuffer(stored.content) ? stored.content : Buffer.from(stored.content);
    const pageNumber = have + 1;
    const started = Date.now();
    const rendered = await renderUploadPage(bytes, stored.mime, stored.filename, pageNumber);
    await sql(
      `insert into pages (id, document_id, check_id, page_number, image_jpeg, width, height, text_layer, read_status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')`,
      [randomUUID(), doc.id, checkId, rendered.pageNumber, rendered.jpeg, rendered.width, rendered.height, rendered.textLayer],
    );
    logEvent("prepare_page", {
      status: "ok",
      durationMs: Date.now() - started,
      pageNumber,
      role: doc.role,
    });
    const prepared = have + 1;
    if (prepared >= need) await sql(`update documents set read_status = 'pending' where id = $1`, [doc.id]);
    return { done: false, documentId: doc.id, filename: doc.filename, pageNumber, pageCount: need };
  }
  return { done: true };
}

export async function deleteDocument(checkId: string, documentId: string, stage: string): Promise<void> {
  const check = await getCheck(checkId, stage);
  if (!check) throw new Error("Check not found.");
  await sql(`delete from pages where document_id = $1 and check_id = $2`, [documentId, checkId]);
  await sql(`delete from documents where id = $1 and check_id = $2`, [documentId, checkId]);
  await sql(`delete from corrections where check_id = $1 and document_id = $2`, [checkId, documentId]);
  await touch(checkId, "draft");
}

export async function readNextPage(checkId: string, stage: string, onlyPageId?: string): Promise<{
  done: boolean;
  pageId?: string;
  pageNumber?: number;
  pageCount?: number;
  documentId?: string;
  filename?: string;
  role?: DocRole;
  pagesDone?: number;
  pagesTotal?: number;
  waiting?: boolean;
  failures?: { filename: string; pageNumber: number; error: string }[];
  error?: string;
}> {
  const check = await getCheck(checkId, stage);
  if (!check) throw new Error("Check not found.");
  const deadline = Date.now() + READ_REQUEST_BUDGET_MS;
  await sql(
    `update pages set read_status = 'pending', read_started_at = null
     where check_id = $1 and read_status = 'reading' and deferred_id is null`,
    [checkId],
  );

  const pages = await loadReadPages(checkId);
  const inFlight = pages.filter((page) => page.read_status === "reading" && page.deferred_id);
  for (const page of inFlight) {
    if (Date.now() > deadline) break;
    await pollOne(page);
  }

  const afterPoll = await loadReadPages(checkId);
  const active = afterPoll.filter((page) => page.read_status === "reading" && page.deferred_id).length;
  const starters = afterPoll.filter((page) => page.read_status === "pending" && (!onlyPageId || page.id === onlyPageId));
  for (const page of starters.slice(0, Math.max(0, READ_PARALLEL - active))) {
    if (Date.now() > deadline) break;
    await startOne(page);
  }

  const latest = await loadReadPages(checkId);
  const total = latest.length;
  const failures = latest
    .filter((page) => page.read_status === "error")
    .map((page) => ({ filename: page.filename, pageNumber: page.page_number, error: page.error || "Could not read this page." }));
  const verifying = latest.filter((page) => page.read_status === "verifying" || page.read_status === "verify_reading");
  for (const page of verifying) {
    if (Date.now() > deadline) break;
    await verifyOne(page);
  }
  const afterVerify = await loadReadPages(checkId);
  const remaining = afterVerify.filter((page) => page.read_status === "pending" || page.read_status === "reading" || page.read_status === "verifying" || page.read_status === "verify_reading");
  const current = remaining[0] ?? afterVerify.find((page) => page.read_status === "error");
  if (remaining.length === 0) {
    await finishDocuments(checkId);
    const crossed = await crossCheckDifferences(checkId, stage, deadline);
    if (!crossed) {
      return {
        done: false,
        waiting: true,
        pagesDone: afterVerify.filter((page) => page.read_status === "read").length,
        pagesTotal: afterVerify.length,
        failures: afterVerify.filter((page) => page.read_status === "error").map((page) => ({ filename: page.filename, pageNumber: page.page_number, error: page.error || "Could not read this page." })),
      };
    }
  } else await touch(checkId, "reading");
  const donePages = (remaining.length === 0 ? afterVerify : latest);
  return {
    done: remaining.length === 0,
    waiting: remaining.some((page) => page.read_status === "reading" || page.read_status === "verify_reading"),
    pageId: current?.id,
    pageNumber: current?.page_number,
    pageCount: current ? latest.filter((page) => page.document_id === current.document_id).length : undefined,
    documentId: current?.document_id,
    filename: current?.filename,
    role: current?.role,
    pagesDone: donePages.filter((page) => page.read_status === "read").length,
    pagesTotal: total,
    failures,
  };
}

type ReadPage = PageRow & {
  role: DocRole;
  filename: string;
  image_jpeg: Buffer | Uint8Array;
  read_rotation: number;
  deferred_id: string | null;
  deferred_id_b: string | null;
  read_started_ms: number | null;
  read_effort: string | null;
  read_fallback: string | null;
  split_top_json: PageRead | null;
  verify_json: VerifyState | null;
  verify_id: string | null;
};

type VerifyState = {
  phase: "second" | "third" | "reread";
  first: PageRead;
  second?: { name: string; value: string | null; confidence: "high" | "medium" | "low" | "unreadable"; ambiguous: string[] }[];
};

async function loadReadPages(checkId: string): Promise<ReadPage[]> {
  return sql<ReadPage>(
    `select p.id, p.document_id, p.check_id, p.page_number, p.width, p.height, p.read_status,
            p.extraction_json, p.error, p.text_layer, p.image_jpeg, p.read_attempt, p.read_rotation,
            p.deferred_id, p.deferred_id_b, p.read_started_ms, p.read_effort, p.read_fallback, p.split_top_json,
            p.verify_json, p.verify_id,
            d.role, d.filename
     from pages p join documents d on d.id = p.document_id
     where p.check_id = $1
     order by d.created_at, p.page_number`,
    [checkId],
  );
}

async function startOne(page: ReadPage) {
  const started = Date.now();
  try {
    const siblingText = page.role === "permit" || page.role === "awb"
      ? (await sql<{ text_layer: string | null }>(
          `select text_layer from pages where document_id = $1 order by page_number`,
          [page.document_id],
        )).map((row) => row.text_layer ?? "").join("\n")
      : page.text_layer;
    const textRead = siblingText
      ? pageFromText(siblingText, page.page_number, page.id, page.document_id, page.role)
      : null;
    if (textRead && !textMissingField(textRead, page.role)) {
      await sql(
        `update pages set read_status = 'read', extraction_json = $2::jsonb, error = null, read_model = 'text', read_duration_ms = $3, read_http_status = 200, read_error_type = null where id = $1`,
        [page.id, JSON.stringify(applyAwbYear(textRead, page.role)), Date.now() - started],
      );
      return;
    }
    const jpeg = Buffer.isBuffer(page.image_jpeg) ? page.image_jpeg : Buffer.from(page.image_jpeg);
    const rotation = page.read_rotation === 90 || page.read_rotation === 180 || page.read_rotation === 270 ? page.read_rotation : 0;
    const image = rotation ? await rotateJpeg(jpeg, rotation) : jpeg;
    const effort = page.read_effort || readerEffort();
    if (page.read_fallback === "split halves") {
      const halves = await splitJpegHalves(image);
      const top = await startDeferredRead({
        jpeg: halves.top,
        pageNumber: page.page_number,
        pageId: page.id,
        documentId: page.document_id,
        roleHint: page.role,
        filename: page.filename,
        effort,
      });
      const bottom = await startDeferredRead({
        jpeg: halves.bottom,
        pageNumber: page.page_number,
        pageId: page.id,
        documentId: page.document_id,
        roleHint: page.role,
        filename: page.filename,
        effort,
      });
      await sql(
        `update pages set read_status = 'reading', deferred_id = $2, deferred_id_b = $3, read_started_at = now(), read_started_ms = $4,
                read_model = $5, read_http_status = $6, read_attempt = read_attempt + 1, read_effort = $7, error = null
         where id = $1`,
        [page.id, top.requestId, bottom.requestId, Date.now(), readerModel(), top.httpStatus, effort],
      );
      return;
    }
    const job = await startDeferredRead({
      jpeg: image,
      pageNumber: page.page_number,
      pageId: page.id,
      documentId: page.document_id,
      roleHint: page.role,
      filename: page.filename,
      rotation: 0,
      effort,
    });
    await sql(
      `update pages set read_status = 'reading', deferred_id = $2, read_started_at = now(), read_started_ms = $3,
              read_model = $4, read_http_status = $5, read_attempt = read_attempt + 1, error = null, read_error_type = null,
              read_effort = $6
       where id = $1`,
      [page.id, job.requestId, Date.now(), readerModel(), job.httpStatus, effort],
    );
  } catch (error) {
    await handleReadFailure(page, error, started);
  }
}

async function handleReadFailure(page: ReadPage, error: unknown, started: number) {
  const status = error && typeof error === "object" && "httpStatus" in error ? Number((error as { httpStatus?: number }).httpStatus ?? 0) : 0;
  const timedOut = status === 504 || status === 0;
  if (timedOut) {
    const next = fallbackAfterTimeout(page.read_effort || readerEffort(), page.read_fallback);
    if (next) {
      await sql(
        `update pages set read_status = 'pending', deferred_id = null, deferred_id_b = null, read_effort = $2,
                read_fallback = $3, read_http_status = $4, read_error_type = 'timeout', read_started_at = null where id = $1`,
        [page.id, next.effort, next.fallback, status || 504],
      );
      return;
    }
  }
  if (usableRead(page.extraction_json)) {
    await sql(
      `update pages set read_status = 'read', deferred_id = null, deferred_id_b = null, read_started_at = null,
              read_http_status = $2, read_error_type = $3, error = null where id = $1`,
      [page.id, status || null, "kept earlier read"],
    );
    return;
  }
  await markPageError(page, error, started);
}

async function pollOne(page: ReadPage) {
  if (!page.deferred_id) return;
  const started = page.read_started_ms ?? Date.now();
  try {
    const polled = await pollDeferredRead(page.deferred_id, {
      pageNumber: page.page_number,
      pageId: page.id,
      documentId: page.document_id,
    });
    if (!polled.ready) {
      await sql(`update pages set read_http_status = $2 where id = $1`, [page.id, polled.httpStatus || page.read_http_status]);
      return;
    }
    if (page.deferred_id_b) {
      if (!page.split_top_json) {
        await sql(`update pages set split_top_json = $2::jsonb where id = $1`, [page.id, JSON.stringify(polled.page)]);
        return;
      }
      const bottom = await pollDeferredRead(page.deferred_id_b, {
        pageNumber: page.page_number,
        pageId: page.id,
        documentId: page.document_id,
      });
      if (!bottom.ready) return;
      polled.page = mergeHalfReads(page.split_top_json, bottom.page);
    }
    const siblingText = page.role === "permit" || page.role === "awb"
      ? (await sql<{ text_layer: string | null }>(
          `select text_layer from pages where document_id = $1 order by page_number`,
          [page.document_id],
        )).map((row) => row.text_layer ?? "").join("\n")
      : page.text_layer;
    const textRead = siblingText
      ? pageFromText(siblingText, page.page_number, page.id, page.document_id, page.role)
      : null;
    const merged = textRead ? fillMissing(textRead, polled.page) : polled.page;
    const previous = page.extraction_json;
    const best = betterPage(previous, merged, page.role);
    const turn = best.rotateNeeded === 90 || best.rotateNeeded === 180 || best.rotateNeeded === 270 ? best.rotateNeeded : 0;
    const sidewaysWeak = (best.orientation === "rotated" || turn !== 0) && pageNeedsAnotherLook(best, page.role);
    const alreadyTurned = (page.read_rotation ?? 0) !== 0;
    if (sidewaysWeak && !alreadyTurned && turn) {
      await sql(
        `update pages set read_status = 'pending', extraction_json = $2::jsonb, read_rotation = $3, deferred_id = null,
                read_started_at = null, read_duration_ms = $4, read_http_status = 200, error = null,
                read_prompt_tokens = $5, read_completion_tokens = $6 where id = $1`,
        [page.id, JSON.stringify(best), turn, Date.now() - started, polled.promptTokens, polled.completionTokens],
      );
      return;
    }
    const finished = applyAwbYear(best, page.role);
    if (needsVerify(page.role)) {
      await sql(
        `update pages set read_status = 'verifying', extraction_json = $2::jsonb, error = null, deferred_id = null, deferred_id_b = null,
                read_started_at = null, read_duration_ms = $3, read_http_status = 200, read_error_type = null,
                read_prompt_tokens = $4, read_completion_tokens = $5, verify_json = $6::jsonb, verify_id = null where id = $1`,
        [page.id, JSON.stringify(finished), Date.now() - started, polled.promptTokens, polled.completionTokens, JSON.stringify({ phase: "second", first: finished })],
      );
      return;
    }
    await sql(
      `update pages set read_status = 'read', extraction_json = $2::jsonb, error = null, deferred_id = null, deferred_id_b = null,
              read_started_at = null, read_duration_ms = $3, read_http_status = 200, read_error_type = null,
              read_prompt_tokens = $4, read_completion_tokens = $5 where id = $1`,
      [page.id, JSON.stringify(finished), Date.now() - started, polled.promptTokens, polled.completionTokens],
    );
  } catch (error) {
    await handleReadFailure(page, error, started);
  }
}

async function markPageError(page: ReadPage, error: unknown, started: number) {
  const message = error instanceof Error ? error.message : "Could not read this page.";
  const errorType = error && typeof error === "object" && "errorType" in error ? String((error as { errorType?: string }).errorType ?? "error") : "error";
  const httpStatus = error && typeof error === "object" && "httpStatus" in error ? Number((error as { httpStatus?: number }).httpStatus ?? 0) : null;
  await sql(
    `update pages set read_status = 'error', error = $2, deferred_id = null, read_started_at = null,
            read_duration_ms = $3, read_http_status = $4, read_error_type = $5, read_model = $6 where id = $1`,
    [page.id, message.slice(0, 500), Date.now() - started, httpStatus, errorType, readerModel()],
  );
  logEvent("page_read", {
    status: "error",
    durationMs: Date.now() - started,
    pageNumber: page.page_number,
    role: page.role,
    modelError: safeError(error),
  });
}

function textMissingField(page: PageRead, role: DocRole): boolean {
  if (role === "awb") {
    return !page.awbNumber || !page.departureDate || !page.departureAirport || !page.destinationAirport || !page.consignee;
  }
  if (role === "permit") {
    return !page.permitNumber || !page.permitValidUntil || !page.arrivalDate || !page.pets[0]?.microchip || !page.pets[0]?.breed;
  }
  return true;
}

export function fillMissing(text: PageRead, vision: PageRead): PageRead {
  const merged: PageRead = { ...vision, fieldConfidence: { ...vision.fieldConfidence } };
  const disagreements: string[] = [];
  const keys: (keyof PageRead)[] = [
    "certificateNumber", "awbNumber", "departureDate", "arrivalDate", "departureAirport",
    "destinationAirport", "destinationCountry", "consignee", "consignor", "owner",
    "permitNumber", "permitValidFrom", "permitValidUntil", "permitPort",
  ];
  for (const key of keys) {
    const textValue = text[key];
    const visionValue = vision[key];
    if (typeof textValue === "string" && textValue.trim() && typeof visionValue === "string" && visionValue.trim() && textValue.trim() !== visionValue.trim()) {
      disagreements.push(`${String(key)}: text "${textValue}" / image "${visionValue}"`);
      merged.fieldConfidence[String(key)] = "low";
      continue;
    }
    if (typeof textValue === "string" && textValue.trim()) {
      (merged[key] as string | null) = textValue;
      merged.fieldConfidence[String(key)] = text.fieldConfidence[String(key)] ?? "high";
    }
  }
  if (text.pets[0] && vision.pets[0]) {
    merged.pets = [{
      ...vision.pets[0],
      microchip: text.pets[0].microchip || vision.pets[0].microchip,
      breed: text.pets[0].breed || vision.pets[0].breed,
      species: text.pets[0].species || vision.pets[0].species,
    }, ...vision.pets.slice(1)];
  } else if (text.pets.length && !vision.pets.length) {
    merged.pets = text.pets;
  }
  merged.notes = [text.notes, vision.notes, disagreements.length ? `Text and image disagree. ${disagreements.join("; ")}` : null].filter(Boolean).join(" ");
  return merged;
}

function mergeHalfReads(top: PageRead, bottom: PageRead): PageRead {
  const merged: PageRead = { ...top, pets: top.pets.length ? top.pets : bottom.pets };
  const keys: (keyof PageRead)[] = [
    "certificateNumber", "awbNumber", "departureDate", "arrivalDate", "departureAirport",
    "destinationAirport", "destinationCountry", "consignee", "consignor", "owner",
    "permitNumber", "permitValidFrom", "permitValidUntil", "permitPort",
  ];
  for (const key of keys) {
    if (!merged[key] && bottom[key]) (merged[key] as string | null) = bottom[key] as string | null;
  }
  if (!merged.pets[0] && bottom.pets[0]) merged.pets = bottom.pets;
  else if (merged.pets[0] && bottom.pets[0]) {
    const pet = { ...merged.pets[0] };
    for (const key of ["name", "microchip", "species", "breed", "sex", "dateOfBirth", "colour"] as const) {
      if (!pet[key] && bottom.pets[0][key]) pet[key] = bottom.pets[0][key];
    }
    pet.rabies = pet.rabies.length ? pet.rabies : bottom.pets[0].rabies;
    pet.otherVaccines = pet.otherVaccines.length ? pet.otherVaccines : bottom.pets[0].otherVaccines;
    pet.parasites = pet.parasites.length ? pet.parasites : bottom.pets[0].parasites;
    merged.pets = [pet, ...merged.pets.slice(1)];
  }
  merged.readable = top.readable || bottom.readable;
  return merged;
}

function applyAwbYear(page: PageRead, role: string): PageRead {
  if (role !== "awb" || !page.departureDate) return page;
  const worked = yearFromExecution(page.departureDate, page.executionDate || page.issueDate);
  if (!worked) return page;
  return { ...page, departureDate: worked.value, departureDateWorkedOut: worked.workedOut };
}

async function verifyOne(page: ReadPage) {
  const jpeg = Buffer.isBuffer(page.image_jpeg) ? page.image_jpeg : Buffer.from(page.image_jpeg);
  const state = page.verify_json ?? { phase: "second" as const, first: page.extraction_json! };
  if (!state.first) {
    await sql(`update pages set read_status = 'read' where id = $1`, [page.id]);
    return;
  }
  try {
    if (page.read_status === "verify_reading" && page.verify_id) {
      const polled = await pollDeferredCropRead(page.verify_id);
      if (!polled.ready) return;
      if (state.phase === "second") {
        const disagree = fieldsNeedingThirdRead(state.first, polled.fields);
        if (disagree.length) {
          const crops = await cropsForPage(jpeg, state.first);
          const job = await startDeferredCropRead({ images: crops, pageNumber: page.page_number, effort: "medium" });
          await sql(
            `update pages set read_status = 'verify_reading', verify_id = $2, verify_json = $3::jsonb where id = $1`,
            [page.id, job.requestId, JSON.stringify({ ...state, phase: "third", second: polled.fields })],
          );
          return;
        }
        const reconciled = reconcilePage(state.first, polled.fields);
        const badDates = impossibleDateFields(reconciled);
        if (badDates.length) {
          const crops = await cropsForPage(jpeg, reconciled);
          const job = await startDeferredCropRead({ images: crops, pageNumber: page.page_number, effort: "medium" });
          await sql(
            `update pages set read_status = 'verify_reading', verify_id = $2, verify_json = $3::jsonb, extraction_json = $4::jsonb where id = $1`,
            [page.id, job.requestId, JSON.stringify({ phase: "reread", first: reconciled, second: polled.fields }), JSON.stringify(reconciled)],
          );
          return;
        }
        await sql(
          `update pages set read_status = 'read', extraction_json = $2::jsonb, verify_id = null, verify_json = $3::jsonb where id = $1`,
          [page.id, JSON.stringify(reconciled), JSON.stringify({ ...state, phase: "second", second: polled.fields })],
        );
        return;
      }
      if (state.phase === "third") {
        const reconciled = reconcilePage(state.first, state.second ?? [], polled.fields);
        await sql(
          `update pages set read_status = 'read', extraction_json = $2::jsonb, verify_id = null where id = $1`,
          [page.id, JSON.stringify(reconciled)],
        );
        return;
      }
      const reread = reconcilePage(state.first, polled.fields);
      const stillBad = impossibleDateFields(reread);
      const kept = stillBad.length ? markUnread(reread, stillBad) : reread;
      await sql(
        `update pages set read_status = 'read', extraction_json = $2::jsonb, verify_id = null where id = $1`,
        [page.id, JSON.stringify(kept)],
      );
      return;
    }
    const crops = await cropsForPage(jpeg, state.first);
    const job = await startDeferredCropRead({ images: crops, pageNumber: page.page_number, effort: "medium" });
    await sql(
      `update pages set read_status = 'verify_reading', verify_id = $2, verify_json = $3::jsonb where id = $1`,
      [page.id, job.requestId, JSON.stringify(state)],
    );
  } catch (error) {
    const kept = state.first;
    for (const key of Object.keys(kept.fieldConfidence)) {
      if (kept.fieldConfidence[key] === "high") kept.fieldConfidence[key] = "medium";
    }
    await sql(
      `update pages set read_status = 'read', extraction_json = $2::jsonb, verify_id = null, read_error_type = $3 where id = $1`,
      [page.id, JSON.stringify(kept), "verify_failed"],
    );
    logEvent("page_verify", { status: "kept_first_at_medium", pageNumber: page.page_number, modelError: safeError(error) });
  }
}

async function crossCheckDifferences(checkId: string, stage: string, deadline: number): Promise<boolean> {
  const rows = await sql<{ cross_verify_json: { done?: boolean; pending?: { pageId: string; field: string }[]; jobId?: string; current?: { pageId: string; field: string } } | null }>(
    `select cross_verify_json from checks where id = $1`,
    [checkId],
  );
  const state = rows[0]?.cross_verify_json ?? {};
  if (state.done) return true;
  if (state.jobId && state.current) {
    if (Date.now() > deadline) return false;
    try {
      const polled = await pollDeferredCropRead(state.jobId);
      if (!polled.ready) return false;
      const pages = await sql<{ extraction_json: PageRead | null }>(`select extraction_json from pages where id = $1`, [state.current.pageId]);
      const page = pages[0]?.extraction_json;
      const close = polled.fields[0];
      if (page && close?.value) {
        const next = structuredClone(page);
        next.notes = [next.notes, "A close-up re-read was made after two papers differed. The close-up value was kept as read."].filter(Boolean).join(" ");
        await sql(`update pages set extraction_json = $2::jsonb where id = $1`, [state.current.pageId, JSON.stringify(applyCloseUp(next, state.current.field, close.value, close.confidence, close.ambiguous))]);
      }
      const pending = (state.pending ?? []).filter((item) => !(item.pageId === state.current?.pageId && item.field === state.current?.field));
      await sql(`update checks set cross_verify_json = $2::jsonb where id = $1`, [checkId, JSON.stringify({ pending, done: pending.length === 0 })]);
      if (pending.length === 0) {
        await finishDocuments(checkId);
        return true;
      }
      return false;
    } catch {
      await sql(`update checks set cross_verify_json = $2::jsonb where id = $1`, [checkId, JSON.stringify({ done: true })]);
      return true;
    }
  }
  const result = await runCompare(checkId, stage);
  const pending = result.findings
    .filter((item) => (item.severity === "problem" || item.severity === "check") && item.pageId && item.earlierPageId)
    .flatMap((item) => [
      { pageId: item.pageId!, field: item.field },
      { pageId: item.earlierPageId!, field: item.field },
    ]);
  const unique = pending.filter((item, index) => pending.findIndex((other) => other.pageId === item.pageId && other.field === item.field) === index);
  if (!unique.length) {
    await sql(`update checks set cross_verify_json = $2::jsonb where id = $1`, [checkId, JSON.stringify({ done: true })]);
    return true;
  }
  const current = unique[0];
  const image = await getPageImage(current.pageId, checkId);
  if (!image) {
    await sql(`update checks set cross_verify_json = $2::jsonb where id = $1`, [checkId, JSON.stringify({ pending: unique.slice(1), done: unique.length <= 1 })]);
    return unique.length <= 1;
  }
  const crop = await cropEnlarge(image);
  const job = await startDeferredCropRead({
    images: [{ jpeg: crop, label: `Close-up of the ${current.field} area. Transcribe only what is visible. No expected value is given.` }],
    pageNumber: 1,
    effort: "medium",
  });
  await sql(
    `update checks set cross_verify_json = $2::jsonb where id = $1`,
    [checkId, JSON.stringify({ pending: unique, jobId: job.requestId, current })],
  );
  return false;
}

function applyCloseUp(page: PageRead, field: string, value: string, confidence: PageRead["fieldConfidence"][string], ambiguous: string[]): PageRead {
  const next = structuredClone(page);
  next.ambiguous = { ...(next.ambiguous ?? {}), [field]: ambiguous };
  if (field === "microchip" && next.pets[0]) next.pets[0].microchip = value;
  if (field === "date of birth" && next.pets[0]) next.pets[0].dateOfBirth = value;
  if (field === "rabies batch" && next.pets[0]?.rabies[0]) next.pets[0].rabies[0].batch = value;
  if (field === "rabies date" && next.pets[0]?.rabies[0]) next.pets[0].rabies[0].dateGiven = value;
  if (field === "rabies valid until" && next.pets[0]?.rabies[0]) next.pets[0].rabies[0].validUntil = value;
  if (field === "rabies vaccine" && next.pets[0]?.rabies[0]) next.pets[0].rabies[0].vaccineName = value;
  if (field === "rabies manufacturer" && next.pets[0]?.rabies[0]) next.pets[0].rabies[0].manufacturer = value;
  if (confidence) next.fieldConfidence[field] = confidence;
  return next;
}

async function finishDocuments(checkId: string) {
  const docs = await listDocuments(checkId);
  for (const doc of docs) {
    const pages = await sql<{ id: string; page_number: number; read_status: string; extraction_json: PageRead | null; error: string | null }>(
      `select id, page_number, read_status, extraction_json, error from pages where document_id = $1 order by page_number`,
      [doc.id],
    );
    const reads = pages.map((page) => page.extraction_json).filter((page): page is PageRead => Boolean(page));
    const failed = pages.filter((page) => page.read_status === "error");
    const extraction = extractionFromPages(doc.id, doc.role, doc.filename, reads);
    if (failed.length) {
      extraction.unreadablePages.push(...failed.map((page) => page.page_number));
    }
    const pending = pages.some((page) => page.read_status === "pending" || page.read_status === "reading" || page.read_status === "verifying" || page.read_status === "verify_reading")
      || ((doc.page_count ?? 0) > pages.length);
    await sql(
      `update documents set read_status = $2, extraction_json = $3::jsonb, error = $4 where id = $1`,
      [doc.id, pending ? "reading" : failed.length ? "error" : "read", JSON.stringify(extraction), failed[0]?.error ?? null],
    );
  }
  const still = await sql<{ n: string }>(
    `select count(*)::text as n from pages where check_id = $1 and read_status = 'pending'`,
    [checkId],
  );
  await touch(checkId, still[0]?.n === "0" ? "ready" : "reading");
}

export async function runCompare(checkId: string, stage: string): Promise<CheckResult> {
  const check = await getCheck(checkId, stage);
  if (!check) throw new Error("Check not found.");
  const docs = await listDocuments(checkId);
  const corrections = await sql<{ document_id: string; field_path: string; value: string }>(
    `select document_id, field_path, value from corrections where check_id = $1 order by created_at`,
    [checkId],
  );
  const extractions: DocExtraction[] = [];
  const pageRows = await listPages(checkId);
  const uploaded = docs.map((doc) => ({
    role: doc.role,
    read: Boolean(doc.extraction_json),
    filename: doc.filename,
    unreadPages: pageRows.filter((page) => page.document_id === doc.id && page.read_status !== "read").map((page) => page.page_number),
  }));
  for (const doc of docs) {
    if (!doc.extraction_json) continue;
    const pages = await sql<{ extraction_json: PageRead | null }>(
      `select extraction_json from pages where document_id = $1 order by page_number`,
      [doc.id],
    );
    const reads = pages.map((page) => page.extraction_json).filter((page): page is PageRead => Boolean(page));
    let extraction = doc.extraction_json;
    const docCorrections = corrections.filter((item) => item.document_id === doc.id);
    extraction = applyCorrections(extraction, docCorrections);
    extractions.push(extraction);
    if (doc.role === "export_certificate") {
      const anexo = anexoFromPages(doc.id, doc.filename, reads);
      if (anexo) extractions.push(applyCorrections(anexo, docCorrections));
    }
  }
  const result = compareShipment({ destination: check.destination, documents: extractions, uploaded });
  await sql(
    `update checks set result_json = $2::jsonb, outcome = $3, status = 'checked', updated_at = now() where id = $1`,
    [checkId, JSON.stringify(result), result.outcome],
  );
  return result;
}

export async function saveCorrection(input: {
  checkId: string;
  stage: string;
  documentId: string;
  fieldPath: string;
  value: string;
  name: string;
}): Promise<void> {
  const check = await getCheck(input.checkId, input.stage);
  if (!check) throw new Error("Check not found.");
  await sql(
    `insert into corrections (id, check_id, document_id, field_path, value, created_by_name)
     values ($1, $2, $3, $4, $5, $6)`,
    [randomUUID(), input.checkId, input.documentId, input.fieldPath, input.value, input.name],
  );
  await touch(input.checkId, "ready");
}

export async function checkDetail(checkId: string, stage: string) {
  const check = await getCheck(checkId, stage);
  if (!check) return null;
  const documents = await listDocuments(checkId);
  const pages = await listPages(checkId);
  const corrections = await sql(
    `select id, document_id, field_path, value, created_by_name, created_at::text
     from corrections where check_id = $1 order by created_at`,
    [checkId],
  );
  return { check, documents, pages, corrections };
}

async function touch(checkId: string, status: string) {
  await sql(`update checks set status = $2, updated_at = now() where id = $1`, [checkId, status]);
}
