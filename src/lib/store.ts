import { randomUUID } from "node:crypto";
import { sql } from "./db";
import { compareShipment } from "./compare";
import { anexoFromPages, applyCorrections, extractionFromPages } from "./extract";
import { CHECK_READER_CALL_LIMIT, DEFERRED_STUCK_MS, MAX_CHECKS_PER_VIEWER, MAX_DOCUMENTS_PER_CHECK, MAX_FILE_BYTES, READ_PARALLEL, READ_STALE_MS, UPLOAD_CHUNK_BYTES, pageCallLimit } from "./limits";
import { logEvent, safeError } from "./log";
import { chooseRotation } from "./orient";
import { countUploadPages, pageLooksBlank, renderUploadPage, splitSpread } from "./pages";
import { fallbackAfterTimeout, pollDeferredRead, readPageSync, readerModel, usableRead } from "./reader";
import { yearFromExecution } from "./normalize";
import { pageFromText } from "./text-extract";
import { keyDetailsError, readKeyDetails } from "./key-details";
import { buildMasterRecord, masterAsKeyDetails, type MasterRecord } from "./master-record";
import type { CheckResult, DocExtraction, DocRole, KeyDetails, PageRead } from "./types";
import { joinHalves, markPageUncertain, needsDoubleRead, readsDisagree, reconcileFullReads, sanitizePage } from "./verify";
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
  route_504s?: number;
  key_details?: KeyDetails | null;
  read_other_papers?: boolean;
  master_record?: import("./master-record").MasterRecord | null;
  travel_date?: string | null;
  origin?: string | null;
  approved_at?: string | null;
  approved_by?: string | null;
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
  spread?: boolean;
  attempt_log?: { reason: string; durationMs: number; phase?: string; kind?: string; source?: string; at?: number }[];
  read_started_ms?: number | null;
  read_rotation?: number | null;
  pick_suggested?: boolean | null;
  read_seconds?: number | string | null;
  orient_done?: boolean | null;
}

const ROLES: DocRole[] = ["passport", "cvs", "awb", "permit", "other", "export_certificate", "anexo_c"];

export function isRole(value: string): value is DocRole {
  return ROLES.includes(value as DocRole);
}

export async function listChecks(stage: string, ownerSub?: string): Promise<CheckRow[]> {
  return sql<CheckRow>(
    `select id, stage, title, destination, status, outcome, created_by_sub, created_by_name,
            created_at::text, updated_at::text, result_json, route_504s, key_details, read_other_papers,
            master_record, travel_date, origin, approved_at::text, approved_by
     from checks where stage = $1 and ($2::text is null or created_by_sub = $2) order by updated_at desc`,
    [stage, ownerSub ?? null],
  );
}

export async function getCheck(id: string, stage: string, ownerSub?: string): Promise<CheckRow | null> {
  const rows = await sql<CheckRow>(
    `select id, stage, title, destination, status, outcome, created_by_sub, created_by_name,
            created_at::text, updated_at::text, result_json, route_504s, key_details, read_other_papers,
            master_record, travel_date, origin, approved_at::text, approved_by
     from checks where id = $1 and stage = $2 and ($3::text is null or created_by_sub = $3)`,
    [id, stage, ownerSub ?? null],
  );
  return rows[0] ?? null;
}

export async function createCheck(input: {
  stage: string;
  title: string;
  destination: string;
  sub: string;
  name: string;
  origin?: string;
  travelDate?: string;
}): Promise<CheckRow> {
  const existing = await sql<{ n: string }>(
    `select count(*)::text as n from checks where stage = $1 and created_by_sub = $2`,
    [input.stage, input.sub],
  );
  if (Number(existing[0]?.n ?? 0) >= MAX_CHECKS_PER_VIEWER) throw new Error("This account already has the maximum number of checks.");
  const id = randomUUID();
  await sql(
    `insert into checks (id, stage, title, destination, status, created_by_sub, created_by_name, origin, travel_date)
     values ($1, $2, $3, $4, 'draft', $5, $6, $7, $8)`,
    [id, input.stage, input.title, input.destination, input.sub, input.name, input.origin?.trim() || null, input.travelDate?.trim() || null],
  );
  const row = await getCheck(id, input.stage);
  if (!row) throw new Error("Could not create the check.");
  return row;
}

export function certificateOnly(check: CheckRow): boolean {
  return Boolean(readKeyDetails(check.key_details)) && check.read_other_papers !== true;
}

export async function saveKeyDetails(checkId: string, stage: string, details: KeyDetails, readOtherPapers: boolean, ownerSub?: string): Promise<CheckRow> {
  const check = await getCheck(checkId, stage, ownerSub);
  if (!check) throw new Error("Check not found.");
  const error = keyDetailsError(details);
  if (error) throw new Error(error);
  await sql(
    `update checks set key_details = $2::jsonb, read_other_papers = $3, result_json = null, outcome = null, updated_at = now()
     where id = $1`,
    [checkId, JSON.stringify(details), readOtherPapers],
  );
  await applyReadScope(checkId, stage, ownerSub);
  await refreshMasterRecord(checkId, stage, ownerSub);
  const row = await getCheck(checkId, stage, ownerSub);
  if (!row) throw new Error("Check not found.");
  return row;
}

export async function applyReadScope(checkId: string, stage: string, ownerSub?: string): Promise<void> {
  const check = await getCheck(checkId, stage, ownerSub);
  if (!check) return;
  if (certificateOnly(check)) {
    await sql(
      `update pages set read_status = 'skipped'
       where check_id = $1 and read_status in ('pending', 'hold', 'error')
         and document_id in (select id from documents where check_id = $1 and role not in ('export_certificate', 'anexo_c'))`,
      [checkId],
    );
    return;
  }
  if (check.read_other_papers === true && readKeyDetails(check.key_details)) {
    await sql(
      `update pages set read_status = case when extraction_json is not null then 'read' else 'pending' end
       where check_id = $1 and read_status = 'skipped'
         and document_id in (select id from documents where check_id = $1 and role <> 'passport')`,
      [checkId],
    );
    await sql(
      `update pages set read_status = case when extraction_json is not null then 'read' else 'hold' end
       where check_id = $1 and read_status = 'skipped'
         and document_id in (select id from documents where check_id = $1 and role = 'passport')`,
      [checkId],
    );
  }
}

export async function deleteCheck(id: string, stage: string, ownerSub?: string): Promise<boolean> {
  const rows = await sql<{ id: string }>(
    `delete from checks where id = $1 and stage = $2 and ($3::text is null or created_by_sub = $3) returning id`,
    [id, stage, ownerSub ?? null],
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
            read_effort, read_fallback, read_prompt_tokens, read_completion_tokens,
            read_rotation, first_json, second_json, third_json, spread, read_started_ms, attempt_log, pick_suggested, read_seconds, orient_done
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
  ownerSub?: string;
}): Promise<DocumentRow> {
  const check = await getCheck(input.checkId, input.stage, input.ownerSub);
  if (!check) throw new Error("Check not found.");
  if (input.bytes.length > MAX_FILE_BYTES) throw new Error("That file is larger than 40 MB.");
  const hash = sha256Hex(input.bytes);
  const duplicate = await findDuplicate(input.checkId, input.role, hash);
  if (duplicate) {
    const error = new Error("This file is already saved.");
    (error as Error & { duplicateId?: string }).duplicateId = duplicate.id;
    throw error;
  }
  const saved = await sql<{ n: string }>(`select count(*)::text as n from documents where check_id = $1`, [input.checkId]);
  if (Number(saved[0]?.n ?? 0) >= MAX_DOCUMENTS_PER_CHECK) throw new Error("This check already has the maximum number of files.");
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
  ownerSub?: string;
}): Promise<{ sessionId: string; chunkSize: number; chunkCount: number; duplicate?: DocumentRow }> {
  const check = await getCheck(input.checkId, input.stage, input.ownerSub);
  if (!check) throw new Error("Check not found.");
  if (input.byteSize <= 0) throw new Error("That file is empty.");
  if (input.byteSize > MAX_FILE_BYTES) throw new Error("That file is larger than 40 MB.");
  if (input.sha256) {
    const duplicate = await findDuplicate(input.checkId, input.role, input.sha256);
    if (duplicate && !input.replace) return { sessionId: "", chunkSize: UPLOAD_CHUNK_BYTES, chunkCount: 0, duplicate };
  }
  if (input.replace) {
    const existing = (await listDocuments(input.checkId)).filter((doc) => doc.role === input.role);
    for (const doc of existing) await deleteDocument(input.checkId, doc.id, input.stage, input.ownerSub);
  }
  const saved = await sql<{ n: string }>(`select count(*)::text as n from documents where check_id = $1`, [input.checkId]);
  if (Number(saved[0]?.n ?? 0) >= MAX_DOCUMENTS_PER_CHECK) throw new Error("This check already has the maximum number of files.");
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
  ownerSub?: string;
}): Promise<void> {
  const check = await getCheck(input.checkId, input.stage, input.ownerSub);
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
  ownerSub?: string;
}): Promise<DocumentRow> {
  const check = await getCheck(input.checkId, input.stage, input.ownerSub);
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
    ownerSub: input.ownerSub,
  });
  await sql(`update upload_sessions set status = 'complete' where id = $1`, [input.sessionId]);
  await sql(`delete from upload_chunks where session_id = $1`, [input.sessionId]);
  return document;
}

async function dropDuplicatePages(checkId: string) {
  const rows = await sql<{ id: string; document_id: string; page_number: number; read_status: string; read_attempt: number }>(
    `select id, document_id, page_number, read_status, read_attempt from pages where check_id = $1`,
    [checkId],
  );
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.document_id}|${row.page_number}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const drop: string[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((left, right) => {
      const rank = (status: string) => status === "read" ? 0 : status === "error" ? 2 : 1;
      return rank(left.read_status) - rank(right.read_status) || (right.read_attempt ?? 0) - (left.read_attempt ?? 0);
    });
    drop.push(...group.slice(1).map((row) => row.id));
  }
  if (!drop.length) return;
  for (const id of drop) await sql(`delete from pages where id = $1`, [id]);
  await sql(
    `update checks set reader_calls = greatest(reader_calls, coalesce((select sum(reader_calls) from pages where check_id = $1), 0)) where id = $1`,
    [checkId],
  );
}

function firstReadHighOnOtherFields(page: PageRead): boolean {
  const pet = page.pets[0];
  if (!pet) return false;
  const keys = ["species", "breed", "sex", "dateOfBirth"] as const;
  return keys.every((key) => !pet[key] || page.fieldConfidence[key] === "high" || !page.fieldConfidence[key]);
}

async function saveSingleRead(page: ReadPage, read: PageRead, reason: string) {
  const next = structuredClone(read);
  for (const pet of next.pets) {
    next.fieldConfidence.microchip = next.fieldConfidence.microchip === "unreadable" ? "unreadable" : "medium";
    for (const row of [...pet.rabies, ...pet.otherVaccines]) {
      row.cells = { ...row.cells, batch: "medium", dateGiven: row.cells?.dateGiven === "unreadable" ? "unreadable" : "medium", validUntil: row.cells?.validUntil === "unreadable" ? "unreadable" : "medium" };
    }
  }
  next.notes = [next.notes, `Single read. ${reason}`].filter(Boolean).join(" ");
  await sql(
    `update pages set read_status = 'read', read_phase = 'done', extraction_json = $2::jsonb, first_json = coalesce(first_json, $2::jsonb),
            error = $3, deferred_id = null, deferred_id_b = null, read_error_type = 'single_read' where id = $1`,
    [page.id, JSON.stringify(next), `Single read. ${reason}`.slice(0, 500)],
  );
}

export async function prepareNextPage(checkId: string, stage: string, ownerSub?: string): Promise<{
  done: boolean;
  documentId?: string;
  filename?: string;
  pageNumber?: number;
  pageCount?: number;
}> {
  const check = await getCheck(checkId, stage, ownerSub);
  if (!check) throw new Error("Check not found.");
  const docs = await listDocuments(checkId);
  for (const doc of docs) {
    await dropDuplicatePages(checkId);
    const pages = await sql<{ n: string }>(
      `select count(distinct page_number)::text as n from pages where document_id = $1`,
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
    const existingNumbers = await sql<{ page_number: number }>(
      `select page_number from pages where document_id = $1`,
      [doc.id],
    );
    const taken = new Set(existingNumbers.map((row) => row.page_number));
    let pageNumber = 1;
    while (taken.has(pageNumber) && pageNumber <= need) pageNumber += 1;
    if (pageNumber > need) {
      await sql(`update documents set read_status = 'pending' where id = $1`, [doc.id]);
      continue;
    }
    const started = Date.now();
    const rendered = await renderUploadPage(bytes, stored.mime, stored.filename, pageNumber);
    const skipOther = certificateOnly(check) && doc.role !== "export_certificate" && doc.role !== "anexo_c";
    const passport = doc.role === "passport" && !skipOther;
    const suggested = passport ? !(await pageLooksBlank(rendered.jpeg)) : null;
    const oriented = passport ? await chooseRotation(rendered.jpeg, rendered.textLayer) : { rotateNeeded: 0 as const };
    const inserted = await sql<{ id: string }>(
      `insert into pages (id, document_id, check_id, page_number, image_jpeg, width, height, text_layer, read_status, pick_suggested, read_rotation, orient_done)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       on conflict (document_id, page_number) do nothing
       returning id`,
      [randomUUID(), doc.id, checkId, rendered.pageNumber, rendered.jpeg, rendered.width, rendered.height, rendered.textLayer, skipOther ? "skipped" : passport ? "hold" : "pending", suggested, oriented.rotateNeeded, passport],
    );
    logEvent("prepare_page", {
      status: inserted.length ? "ok" : "exists",
      durationMs: Date.now() - started,
      pageNumber,
      role: doc.role,
    });
    const present = await sql<{ n: string }>(
      `select count(distinct page_number)::text as n from pages where document_id = $1 and page_number between 1 and $2`,
      [doc.id, need],
    );
    if (Number(present[0]?.n ?? 0) >= need) await sql(`update documents set read_status = 'pending' where id = $1`, [doc.id]);
    if (!inserted.length) continue;
    return { done: false, documentId: doc.id, filename: doc.filename, pageNumber, pageCount: need };
  }
  return { done: true };
}

export async function confirmPassportPages(checkId: string, stage: string, pageIds: string[], ownerSub?: string): Promise<void> {
  const check = await getCheck(checkId, stage, ownerSub);
  if (!check) throw new Error("Check not found.");
  const chosen = new Set(pageIds.filter((id) => typeof id === "string" && id));
  if (!chosen.size) throw new Error("Pick at least one passport page.");
  const docs = await sql<{ id: string; page_count: number | null; read_status: string }>(
    `select id, page_count, read_status from documents where check_id = $1 and role = 'passport'`,
    [checkId],
  );
  if (!docs.length) throw new Error("There are no passport pages to pick.");
  for (const doc of docs) {
    const counted = await sql<{ n: string }>(`select count(*)::text as n from pages where document_id = $1`, [doc.id]);
    if (doc.read_status === "preparing" || Number(counted[0]?.n ?? 0) < (doc.page_count ?? 0)) {
      throw new Error("Wait until every passport page is ready.");
    }
  }
  const pages = await sql<{ id: string; read_status: string }>(
    `select pages.id, pages.read_status from pages join documents on documents.id = pages.document_id
     where pages.check_id = $1 and documents.role = 'passport'`,
    [checkId],
  );
  if (!pages.length) throw new Error("There are no passport pages to pick.");
  if ([...chosen].some((id) => !pages.some((page) => page.id === id))) throw new Error("That passport page is not on this check.");
  for (const page of pages) {
    const next = chosen.has(page.id) ? (page.read_status === "read" ? "read" : "pending") : "skipped";
    await sql(
      `update pages set read_status = $2, error = null where id = $1`,
      [page.id, next],
    );
  }
  await touch(checkId, "reading");
}

export async function deleteDocument(checkId: string, documentId: string, stage: string, ownerSub?: string): Promise<void> {
  const check = await getCheck(checkId, stage, ownerSub);
  if (!check) throw new Error("Check not found.");
  await sql(`delete from pages where document_id = $1 and check_id = $2`, [documentId, checkId]);
  await sql(`delete from documents where id = $1 and check_id = $2`, [documentId, checkId]);
  await sql(`delete from corrections where check_id = $1 and document_id = $2`, [checkId, documentId]);
  await touch(checkId, "draft");
}

export async function readNextPage(checkId: string, stage: string, onlyPageId?: string, ownerSub?: string): Promise<{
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
  waitingForPages?: boolean;
  failures?: { filename: string; pageNumber: number; error: string }[];
  error?: string;
}> {
  const check = await getCheck(checkId, stage, ownerSub);
  if (!check) throw new Error("Check not found.");
  await sql(
    `update pages set read_status = 'pending', read_started_at = null
     where check_id = $1 and read_status in ('reading', 'orienting', 'second', 'third') and deferred_id is null
       and (read_started_ms is null or read_started_ms < $2)`,
    [checkId, Date.now() - READ_STALE_MS],
  );
  await dropDuplicatePages(checkId);
  await finishIfCapped(checkId);

  const routeStarted = Date.now();
  const pages = await loadReadPages(checkId);
  const inFlight = pages.filter((page) => ["reading", "second", "third"].includes(page.read_status) && page.deferred_id);
  await Promise.all(inFlight.map((page) => pollOne(page)));

  const afterPoll = await loadReadPages(checkId);
  const starters = afterPoll.filter((page) => page.read_status === "pending" && (!onlyPageId || page.id === onlyPageId) && !(page.read_error_type === "timeout" && (page.read_started_ms ?? 0) > Date.now()));
  const batch = starters.slice(0, Math.max(READ_PARALLEL, starters.length));
  await Promise.all(batch.map(async (starter) => {
    const claimed = await sql<{ id: string }>(
      `update pages set read_status = 'reading', read_started_at = now(), read_started_ms = coalesce(read_started_ms, $2)
       where id = $1 and read_status = 'pending' returning id`,
      [starter.id, Date.now()],
    );
    if (!claimed.length) return;
    const fresh = (await loadReadPages(checkId)).find((page) => page.id === starter.id);
    if (fresh) await startOne(fresh);
  }));
  logEvent("read_advance", {
    durationMs: Date.now() - routeStarted,
    inFlight: inFlight.length,
    starters: starters.length,
  });

  const latest = await loadReadPages(checkId);
  const total = latest.length;
  const failures = latest
    .filter((page) => page.read_status === "error")
    .map((page) => ({ filename: page.filename, pageNumber: page.page_number, error: page.error || "Could not read this page." }));
  const remaining = latest.filter((page) => ["pending", "orienting", "reading", "second", "third"].includes(page.read_status));
  const waitingForPages = latest.some((page) => page.read_status === "hold");
  const current = remaining[0] ?? latest.find((page) => page.read_status === "error");
  if (remaining.length === 0) {
    await finishDocuments(checkId);
    if (!waitingForPages) await compareWhenReady(checkId, stage);
  } else await touch(checkId, "reading");
  return {
    done: remaining.length === 0,
    waitingForPages,
    waiting: remaining.some((page) => page.read_status !== "pending"),
    pageId: current?.id,
    pageNumber: current?.page_number,
    pageCount: current ? latest.filter((page) => page.document_id === current.document_id).length : undefined,
    documentId: current?.document_id,
    filename: current?.filename,
    role: current?.role,
    pagesDone: latest.filter((page) => page.read_status === "read").length,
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
  image_upright: Buffer | Uint8Array | null;
  read_phase: string | null;
  reader_calls: number;
  spread: boolean;
  first_json: PageRead | null;
  second_json: PageRead | null;
  third_json: PageRead | null;
};

async function loadReadPages(checkId: string): Promise<ReadPage[]> {
  return sql<ReadPage>(
    `select p.id, p.document_id, p.check_id, p.page_number, p.width, p.height, p.read_status,
            p.extraction_json, p.error, p.text_layer, p.image_jpeg, p.read_attempt, p.read_rotation,
            p.deferred_id, p.deferred_id_b, p.read_started_ms, p.read_effort, p.read_fallback, p.read_error_type, p.split_top_json,
            p.image_upright, p.read_phase, p.reader_calls, p.spread, p.first_json, p.second_json, p.third_json,
            d.role, d.filename
     from pages p join documents d on d.id = p.document_id
     where p.check_id = $1
     order by case d.role when 'export_certificate' then 0 when 'passport' then 1 when 'cvs' then 2 when 'awb' then 3 when 'permit' then 4 else 5 end, p.page_number`,
    [checkId],
  );
}

async function startOne(page: ReadPage) {
  const started = Date.now();
  if (page.deferred_id) return;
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
        `update pages set read_status = 'read', extraction_json = $2::jsonb, error = null, read_model = 'text', read_duration_ms = $3, read_seconds = $4, read_http_status = 200, read_error_type = null, read_phase = 'done' where id = $1`,
        [page.id, JSON.stringify(applyAwbYear(textRead, page.role)), Date.now() - started, pageSeconds(page, started)],
      );
      return;
    }
    if (!(await canCall(page, 1))) {
      await finishUncertain(page);
      return;
    }
    await startFullRead(page, page.read_phase === "second" || page.read_phase === "third" ? page.read_phase : "first");
  } catch (error) {
    const status = error && typeof error === "object" && "httpStatus" in error ? Number((error as { httpStatus?: number }).httpStatus ?? 0) : 0;
    if (status === 504) await noteAttempt(page, "504 reader", Date.now() - started, "paid", "reader");
    await handleReadFailure(page, error, started);
  }
}

async function startFullRead(page: ReadPage, phase: "first" | "second" | "third") {
  const upright = Buffer.isBuffer(page.image_jpeg) ? page.image_jpeg : Buffer.from(page.image_jpeg);
  const calls = page.spread ? 2 : 1;
  if (!(await canCall(page, calls))) {
    await finishUncertain(page);
    return;
  }
  const rotation = phase === "third" && (page.read_rotation === 90 || page.read_rotation === 180 || page.read_rotation === 270) ? page.read_rotation : 0;
  const started = Date.now();
  if (page.spread) {
    const halves = await splitSpread(upright);
    const [left, right] = await Promise.all([
      readPageSync({ jpeg: halves.left, pageNumber: page.page_number, pageId: page.id, documentId: page.document_id, roleHint: page.role, filename: page.filename, rotation }),
      readPageSync({ jpeg: halves.right, pageNumber: page.page_number, pageId: page.id, documentId: page.document_id, roleHint: page.role, filename: page.filename, rotation }),
    ]);
    await bumpCalls(page, 2);
    await noteAttempt(page, "paid call", Date.now() - started, "paid", "reader");
    await noteAttempt(page, "paid call", Date.now() - started, "paid", "reader");
    const joined = sanitizePage(joinHalves(sanitizePage(left.page), sanitizePage(right.page)));
    await saveRead(page, joined, started, left.promptTokens, left.completionTokens);
    return;
  }
  const result = await readPageSync({
    jpeg: upright,
    pageNumber: page.page_number,
    pageId: page.id,
    documentId: page.document_id,
    roleHint: page.role,
    filename: page.filename,
    rotation,
  });
  await bumpCalls(page, 1);
  await noteAttempt(page, "paid call", Date.now() - started, "paid", "reader");
  let pageRead = sanitizePage(result.page);
  if (pageRead.spread && !page.spread) {
    await sql(`update pages set spread = true where id = $1`, [page.id]);
    page.spread = true;
    await startFullRead(page, phase);
    return;
  }
  const siblingText = page.role === "permit" || page.role === "awb"
    ? (await sql<{ text_layer: string | null }>(
        `select text_layer from pages where document_id = $1 order by page_number`,
        [page.document_id],
      )).map((row) => row.text_layer ?? "").join("\n")
    : page.text_layer;
  const textRead = siblingText ? pageFromText(siblingText, page.page_number, page.id, page.document_id, page.role) : null;
  pageRead = sanitizePage(applyAwbYear(textRead ? fillMissing(textRead, pageRead) : pageRead, page.role));
  await sql(
    `update pages set read_model = $2, read_effort = 'low', read_http_status = $3, read_attempt = read_attempt + 1, read_prompt_tokens = $4, read_completion_tokens = $5 where id = $1`,
    [page.id, readerModel(), result.httpStatus, result.promptTokens, result.completionTokens],
  );
  await saveRead(page, pageRead, started, result.promptTokens, result.completionTokens);
}

async function handleReadFailure(page: ReadPage, error: unknown, started: number) {
  const status = error && typeof error === "object" && "httpStatus" in error ? Number((error as { httpStatus?: number }).httpStatus ?? 0) : 0;
  const timedOut = status === 504 || status === 0;
  if (timedOut) {
    const next = fallbackAfterTimeout(page.read_effort || "medium", page.read_fallback);
    if (next && await canCall(page, page.spread ? 2 : 1)) {
      const wait = Math.min(8000, 1000 * 2 ** Math.max(0, (page.read_attempt ?? 1) - 1));
      await sql(
        `update pages set read_status = 'pending', deferred_id = null, deferred_id_b = null, read_effort = $2,
                read_fallback = $3, read_http_status = $4, read_error_type = 'timeout', read_started_at = null,
                read_started_ms = $5, error = $6 where id = $1`,
        [page.id, next.effort, next.fallback, status || 504, Date.now() + wait, `The reader returned ${status || 504}. Retrying after ${Math.round(wait / 1000)}s.`],
      );
      return;
    }
  }
  if (page.read_phase === "second" || page.read_phase === "third") {
    if (page.first_json && usableRead(page.first_json) && firstReadHighOnOtherFields(page.first_json)) {
      const reason = error instanceof Error ? error.message : "The second read failed.";
      await saveSingleRead(page, page.first_json, reason);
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
  if (page.read_http_status === 504 && (page.read_duration_ms ?? 0) > Date.now()) return;
  const jobStarted = page.read_started_ms ?? Date.now();
  const pollStarted = Date.now();
  try {
    const stuckFor = Date.now() - jobStarted;
    const polled = await pollDeferredRead(page.deferred_id, {
      pageNumber: page.page_number,
      pageId: page.id,
      documentId: page.document_id,
    });
    if (!polled.ready) {
      const pending504 = polled.httpStatus === 504;
      const reason = polled.httpStatus === 0 ? "poll timeout" : pending504 ? "504 reader" : "poll pending";
      await noteAttempt(page, reason, Date.now() - pollStarted, "poll", "reader");
      const backoff = pending504 ? Math.min(8000, 2000 * 2 ** Math.min(3, page.read_attempt ?? 0)) : 0;
      await sql(
        `update pages set read_http_status = $2, read_duration_ms = $3 where id = $1`,
        [page.id, polled.httpStatus || page.read_http_status, backoff ? Date.now() + backoff : page.read_duration_ms],
      );
      if (stuckFor > stuckLimit()) await restartOrFail(page);
      return;
    }
    await noteAttempt(page, "poll ready", Date.now() - pollStarted, "poll", "reader");
    let pageRead = sanitizePage(polled.page);
    if (!page.spread && pageRead.spread && !page.deferred_id_b) {
      await sql(
        `update pages set spread = true, read_status = 'pending', deferred_id = null, deferred_id_b = null, split_top_json = null, read_http_status = 200 where id = $1`,
        [page.id],
      );
      return;
    }
    if (page.deferred_id_b) {
      if (!page.split_top_json) {
        await sql(`update pages set split_top_json = $2::jsonb where id = $1`, [page.id, JSON.stringify(pageRead)]);
        return;
      }
      const right = await pollDeferredRead(page.deferred_id_b, {
        pageNumber: page.page_number,
        pageId: page.id,
        documentId: page.document_id,
      });
      if (!right.ready) {
        const reason = right.httpStatus === 0 ? "poll timeout" : right.httpStatus === 504 ? "504 reader" : "poll pending";
        await noteAttempt(page, reason, Date.now() - pollStarted, "poll", "reader");
        if (stuckFor > stuckLimit()) await restartOrFail(page);
        return;
      }
      pageRead = joinHalves(page.split_top_json, sanitizePage(right.page));
    }
    const siblingText = page.role === "permit" || page.role === "awb"
      ? (await sql<{ text_layer: string | null }>(
          `select text_layer from pages where document_id = $1 order by page_number`,
          [page.document_id],
        )).map((row) => row.text_layer ?? "").join("\n")
      : page.text_layer;
    const textRead = siblingText ? pageFromText(siblingText, page.page_number, page.id, page.document_id, page.role) : null;
    const merged = sanitizePage(applyAwbYear(textRead ? fillMissing(textRead, pageRead) : pageRead, page.role));
    const phase = page.read_phase === "second" || page.read_phase === "third" ? page.read_phase : "first";
    if (phase === "first") {
      if (!needsDoubleRead(page.role)) {
        await saveRead(page, merged, jobStarted, polled.promptTokens, polled.completionTokens);
        return;
      }
      await sql(
        `update pages set first_json = $2::jsonb, extraction_json = $2::jsonb, read_status = 'pending', read_phase = 'second',
                deferred_id = null, deferred_id_b = null, split_top_json = null, read_prompt_tokens = $3, read_completion_tokens = $4 where id = $1`,
        [page.id, JSON.stringify(merged), polled.promptTokens, polled.completionTokens],
      );
      return;
    }
    if (phase === "second") {
      const first = page.first_json ?? merged;
      const turn = rotationVote(first, merged);
      if (turn && await canCall(page, page.spread ? 2 : 1)) {
        await sql(
          `update pages set second_json = $2::jsonb, read_status = 'pending', read_phase = 'third', read_rotation = $3,
                  deferred_id = null, deferred_id_b = null, split_top_json = null where id = $1`,
          [page.id, JSON.stringify(merged), turn],
        );
        return;
      }
      if (!readsDisagree(first, merged)) {
        await saveRead(page, reconcileFullReads([first, merged]), jobStarted, polled.promptTokens, polled.completionTokens);
        return;
      }
      await sql(
        `update pages set second_json = $2::jsonb, read_status = 'pending', read_phase = 'third', deferred_id = null, deferred_id_b = null, split_top_json = null where id = $1`,
        [page.id, JSON.stringify(merged)],
      );
      return;
    }
    const reads = [page.first_json, page.second_json, merged].filter((item): item is PageRead => Boolean(item));
    await saveRead(page, reconcileFullReads(reads), jobStarted, polled.promptTokens, polled.completionTokens);
  } catch (error) {
    const status = error && typeof error === "object" && "httpStatus" in error ? Number((error as { httpStatus?: number }).httpStatus ?? 0) : 0;
    await noteAttempt(page, status === 504 ? "504 reader" : status === 0 ? "poll timeout" : "other", Date.now() - pollStarted, "poll", "reader");
    if (page.deferred_id && status !== 404) {
      if (Date.now() - jobStarted > stuckLimit()) await restartOrFail(page);
      return;
    }
    await handleReadFailure(page, error, jobStarted);
  }
}

async function noteAttempt(page: ReadPage, reason: string, durationMs: number, kind = "poll", source = "reader") {
  const entry = { reason, durationMs, phase: page.read_phase ?? "first", kind, source, at: Date.now() };
  await sql(`update pages set attempt_log = coalesce(attempt_log, '[]'::jsonb) || $2::jsonb where id = $1`, [page.id, JSON.stringify([entry])]);
}

function stuckLimit(): number {
  const override = Number(process.env.READ_STUCK_MS ?? "");
  return Number.isFinite(override) && override > 0 ? override : DEFERRED_STUCK_MS;
}

async function restartOrFail(page: ReadPage) {
  if (page.read_error_type !== "restarted") {
    await noteAttempt(page, "replaced once", Date.now() - (page.read_started_ms ?? Date.now()), "replace", "reader");
    await sql(
      `update pages set read_status = 'pending', deferred_id = null, deferred_id_b = null, split_top_json = null,
              read_started_at = null, read_error_type = 'restarted', error = 'The reader job stayed unfinished and was started once more.'
       where id = $1`,
      [page.id],
    );
    return;
  }
  await sql(
    `update pages set read_status = 'error', deferred_id = null, deferred_id_b = null, read_started_at = null,
            read_error_type = 'stuck', error = 'The reader job did not finish after one restart.'
     where id = $1`,
    [page.id],
  );
}

function rotationVote(first: PageRead, second: PageRead): 0 | 90 | 180 | 270 {
  const left = first.rotateNeeded ?? 0;
  const right = second.rotateNeeded ?? 0;
  if (left === 90 || left === 180 || left === 270) return left;
  if (right === 90 || right === 180 || right === 270) return right;
  return 0;
}

function displayRotation(reads: (PageRead | null)[]): number {
  const values = reads.filter((item): item is PageRead => Boolean(item)).map((item) => item.rotateNeeded ?? 0);
  if (!values.length) return 0;
  if (values.every((value) => value === values[0])) return values[0];
  return values.find((value) => value !== 0) ?? 0;
}

async function saveRead(page: ReadPage, read: PageRead, started: number, promptTokens: number | null, completionTokens: number | null) {
  const rotation = displayRotation([page.first_json, page.second_json, page.third_json, read]);
  await sql(
    `update pages set read_status = 'read', read_phase = 'done', extraction_json = $2::jsonb, error = null, deferred_id = null, deferred_id_b = null,
            read_started_at = null, read_duration_ms = $3, read_seconds = $7, read_http_status = 200, read_error_type = null, read_rotation = $6,
            read_prompt_tokens = $4, read_completion_tokens = $5 where id = $1 and read_status <> 'skipped'`,
    [page.id, JSON.stringify(read), Date.now() - started, promptTokens, completionTokens, rotation, pageSeconds(page, started)],
  );
}

export async function readerCallsUsed(checkId: string): Promise<number> {
  const checks = await sql<{ reader_calls: number }>(`select reader_calls from checks where id = $1`, [checkId]);
  const pages = await sql<{ reader_calls: string }>(`select coalesce(sum(reader_calls), 0)::text as reader_calls from pages where check_id = $1`, [checkId]);
  return Math.max(Number(checks[0]?.reader_calls ?? 0), Number(pages[0]?.reader_calls ?? 0));
}

async function canCall(page: ReadPage, extra: number): Promise<boolean> {
  const checkCalls = await readerCallsUsed(page.check_id);
  const timeouts = page.read_fallback === "timeout" ? 0 : 0;
  void timeouts;
  return (page.reader_calls ?? 0) + extra <= pageCallLimit(Boolean(page.spread)) + 2 && checkCalls + extra <= CHECK_READER_CALL_LIMIT;
}

async function bumpCalls(page: ReadPage, extra: number) {
  await sql(`update pages set reader_calls = reader_calls + $2 where id = $1`, [page.id, extra]);
  await sql(`update checks set reader_calls = reader_calls + $2 where id = $1`, [page.check_id, extra]);
  page.reader_calls = (page.reader_calls ?? 0) + extra;
}

async function finishUncertain(page: ReadPage) {
  const reads = [page.first_json, page.second_json, page.third_json].filter((item): item is PageRead => Boolean(item));
  const current = reads.length ? reconcileFullReads(reads) : page.extraction_json;
  const requiredUnfinished = needsDoubleRead(page.role) && !page.second_json;
  if (requiredUnfinished && page.first_json && usableRead(page.first_json) && firstReadHighOnOtherFields(page.first_json)) {
    await saveSingleRead(page, page.first_json, page.error || "The second read did not finish.");
    return;
  }
  if (current && usableRead(current) && !requiredUnfinished) {
    await sql(
      `update pages set read_status = 'read', read_phase = 'done', extraction_json = $2::jsonb, deferred_id = null, error = null, read_error_type = 'call_limit' where id = $1`,
      [page.id, JSON.stringify(markPageUncertain(current))],
    );
    return;
  }
  if (requiredUnfinished) {
    await sql(
      `update pages set read_status = 'error', read_phase = 'done', extraction_json = $2::jsonb, error = $3, deferred_id = null, read_error_type = 'required_read_unfinished' where id = $1`,
      [page.id, current ? JSON.stringify(markPageUncertain(current)) : null, "A required second read did not finish."],
    );
    return;
  }
  await sql(
    `update pages set read_status = 'error', read_phase = 'done', error = $2, deferred_id = null where id = $1`,
    [page.id, "The reader call limit was reached before this page could be read."],
  );
}

async function finishIfCapped(checkId: string) {
  if (await readerCallsUsed(checkId) < CHECK_READER_CALL_LIMIT) return;
  const pages = await loadReadPages(checkId);
  for (const page of pages) {
    if (page.read_status === "read" || page.read_status === "error" || page.read_status === "hold" || page.read_status === "skipped") continue;
    await finishUncertain(page);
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
    const pending = pages.some((page) => ["pending", "hold", "orienting", "reading", "second", "third"].includes(page.read_status))
      || ((doc.page_count ?? 0) > pages.length);
    const skippedOnly = pages.length > 0 && pages.every((page) => page.read_status === "skipped");
    await sql(
      `update documents set read_status = $2, extraction_json = $3::jsonb, error = $4 where id = $1`,
      [doc.id, pending ? "reading" : skippedOnly ? "skipped" : failed.length ? "error" : "read", skippedOnly ? null : JSON.stringify(extraction), failed[0]?.error ?? null],
    );
  }
  const still = await sql<{ n: string }>(
    `select count(*)::text as n from pages where check_id = $1 and read_status = 'pending'`,
    [checkId],
  );
  await touch(checkId, still[0]?.n === "0" ? "ready" : "reading");
}

export async function recompareStored(checkId: string, stage: string, ownerSub?: string): Promise<CheckResult> {
  const check = await getCheck(checkId, stage, ownerSub);
  if (!check) throw new Error("Check not found.");
  const pages = await sql<{ id: string; document_id: string; first_json: PageRead | null; second_json: PageRead | null; third_json: PageRead | null }>(
    `select id, document_id, first_json, second_json, third_json from pages where check_id = $1`,
    [checkId],
  );
  for (const page of pages) {
    const reads = [page.first_json, page.second_json, page.third_json].filter((item): item is PageRead => Boolean(item));
    if (!reads.length) continue;
    await sql(`update pages set extraction_json = $2::jsonb where id = $1`, [page.id, JSON.stringify(reconcileFullReads(reads))]);
  }
  await finishDocuments(checkId);
  return runCompare(checkId, stage, ownerSub);
}

function pageSeconds(page: { read_started_ms?: number | null }, started: number): number {
  const from = page.read_started_ms && page.read_started_ms < Date.now() ? page.read_started_ms : started;
  return Math.max(0, Math.round((Date.now() - from) / 100) / 10);
}

async function compareWhenReady(checkId: string, stage: string) {
  const docs = await listDocuments(checkId);
  if (!docs.some((doc) => doc.role === "export_certificate")) return;
  const pages = await listPages(checkId);
  if (pages.some((page) => ["pending", "hold", "orienting", "reading", "second", "third"].includes(page.read_status))) return;
  if (!pages.some((page) => page.read_status === "read")) return;
  await runCompare(checkId, stage);
}

export async function runCompare(checkId: string, stage: string, ownerSub?: string): Promise<CheckResult> {
  const check = await getCheck(checkId, stage, ownerSub);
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
    unreadPages: pageRows.filter((page) => page.document_id === doc.id && page.read_status !== "read" && page.read_status !== "skipped").map((page) => page.page_number),
  }));
  const onlyCertificate = certificateOnly(check);
  for (const doc of docs) {
    if (!doc.extraction_json) continue;
    if (onlyCertificate && doc.role !== "export_certificate" && doc.role !== "anexo_c") continue;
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
  const eyes = await sql<{ document_id: string; field_path: string; value: string; field: string; paper: string; confirmed_by: string; confirmed_at: string }>(
    `select document_id, field_path, value, field, paper, confirmed_by, confirmed_at::text from eye_confirmations where check_id = $1 order by confirmed_at`,
    [checkId],
  );
  for (const eye of eyes) {
    const index = extractions.findIndex((item) => item.documentId === eye.document_id);
    if (index >= 0) extractions[index] = applyCorrections(extractions[index], [{ field_path: eye.field_path, value: eye.value }]);
  }
  const result = compareShipment({
    destination: check.destination,
    documents: extractions,
    uploaded: onlyCertificate ? uploaded.filter((doc) => doc.role === "export_certificate" || doc.role === "anexo_c") : uploaded,
    typed: readKeyDetails(check.key_details) ?? (check.master_record?.confirmed ? masterAsKeyDetails(check.master_record) : null),
    readOtherPapers: check.read_other_papers === true,
  });
  await refreshMasterRecord(checkId, stage, ownerSub);
  if (eyes.length && result.outcome === "all_good") {
    result.eyeConfirmed = eyes.map((eye) => ({
      field: eye.field,
      paper: eye.paper,
      value: eye.value,
      confirmedBy: eye.confirmed_by,
      confirmedAt: eye.confirmed_at,
    }));
    result.summaryEn = `All good. ${eyes.length} value${eyes.length === 1 ? " was" : "s were"} confirmed by eye.`;
    result.summaryEs = `Todo correcto. ${eyes.length} valor${eyes.length === 1 ? "" : "es"} ${eyes.length === 1 ? "se confirmó" : "se confirmaron"} a ojo.`;
  }
  await sql(
    `update checks set result_json = $2::jsonb, outcome = $3, status = 'checked', updated_at = now() where id = $1`,
    [checkId, JSON.stringify(result), result.outcome],
  );
  return result;
}

export async function saveEyeConfirmation(input: {
  checkId: string;
  stage: string;
  documentId: string;
  fieldPath: string;
  field: string;
  paper: string;
  value: string;
  name: string;
  ownerSub?: string;
}): Promise<void> {
  const check = await getCheck(input.checkId, input.stage, input.ownerSub);
  if (!check) throw new Error("Check not found.");
  await sql(
    `insert into eye_confirmations (id, check_id, document_id, field_path, field, paper, value, confirmed_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [randomUUID(), input.checkId, input.documentId, input.fieldPath, input.field, input.paper, input.value, input.name],
  );
}

export async function saveCorrection(input: {
  checkId: string;
  stage: string;
  documentId: string;
  fieldPath: string;
  value: string;
  name: string;
  ownerSub?: string;
  reason?: string;
}): Promise<void> {
  const check = await getCheck(input.checkId, input.stage, input.ownerSub);
  if (!check) throw new Error("Check not found.");
  const previous = await previousReading(input.checkId, input.documentId, input.fieldPath);
  await sql(
    `insert into corrections (id, check_id, document_id, field_path, value, created_by_name)
     values ($1, $2, $3, $4, $5, $6)`,
    [randomUUID(), input.checkId, input.documentId, input.fieldPath, input.value, input.name],
  );
  await sql(
    `insert into audit_events (id, check_id, kind, field, previous_value, next_value, reason, actor_name)
     values ($1, $2, 'correction', $3, $4, $5, $6, $7)`,
    [randomUUID(), input.checkId, input.fieldPath, previous, input.value, input.reason?.trim() || "Manual correction", input.name],
  );
  await touch(input.checkId, "ready");
}

export async function refreshMasterRecord(checkId: string, stage: string, ownerSub?: string): Promise<MasterRecord | null> {
  const check = await getCheck(checkId, stage, ownerSub);
  if (!check) return null;
  const docs = await listDocuments(checkId);
  const passport = docs.find((doc) => doc.role === "passport" && doc.extraction_json)?.extraction_json ?? null;
  const previous = check.master_record ?? null;
  const record = buildMasterRecord(passport, readKeyDetails(check.key_details), previous?.confirmed === true);
  await sql(`update checks set master_record = $2::jsonb, updated_at = now() where id = $1`, [checkId, JSON.stringify(record)]);
  return record;
}

export async function confirmMasterRecord(checkId: string, stage: string, actor: string, ownerSub?: string): Promise<MasterRecord> {
  const record = await refreshMasterRecord(checkId, stage, ownerSub);
  if (!record) throw new Error("Check not found.");
  if (record.uncertain.length) throw new Error("Confirm or type every uncertain critical field first.");
  const confirmed = { ...record, confirmed: true };
  await sql(`update checks set master_record = $2::jsonb, updated_at = now() where id = $1`, [checkId, JSON.stringify(confirmed)]);
  await sql(
    `insert into audit_events (id, check_id, kind, field, next_value, reason, actor_name)
     values ($1, $2, 'master_confirmed', 'master record', null, 'Passport master record confirmed', $3)`,
    [randomUUID(), checkId, actor],
  );
  return confirmed;
}

async function previousReading(checkId: string, documentId: string, fieldPath: string): Promise<string | null> {
  const docs = await sql<{ extraction_json: DocExtraction | null }>(
    `select extraction_json from documents where id = $1 and check_id = $2`,
    [documentId, checkId],
  );
  const extraction = docs[0]?.extraction_json;
  if (!extraction) return null;
  const parts = fieldPath.split(".");
  let cursor: unknown = extraction;
  for (const part of parts) {
    if (cursor == null || typeof cursor !== "object") return null;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  if (cursor && typeof cursor === "object" && "value" in cursor) {
    const value = (cursor as { value?: unknown }).value;
    return typeof value === "string" ? value : null;
  }
  return typeof cursor === "string" ? cursor : null;
}

export async function approveCheck(checkId: string, stage: string, actor: string, ownerSub?: string): Promise<CheckRow> {
  const check = await getCheck(checkId, stage, ownerSub);
  if (!check) throw new Error("Check not found.");
  const findings = check.result_json?.findings ?? [];
  const { canApprove } = await import("./finding-status");
  if (!check.result_json || !canApprove(findings, check.result_json.outcome)) {
    throw new Error("This check still has unresolved problems or reviews, so it cannot be approved.");
  }
  await sql(
    `update checks set status = 'approved', approved_at = now(), approved_by = $2, updated_at = now() where id = $1`,
    [checkId, actor],
  );
  await sql(
    `insert into audit_events (id, check_id, kind, field, next_value, reason, actor_name)
     values ($1, $2, 'approval', 'shipment', 'approved', 'Approved after verification', $3)`,
    [randomUUID(), checkId, actor],
  );
  const row = await getCheck(checkId, stage, ownerSub);
  if (!row) throw new Error("Check not found.");
  return row;
}

export async function deleteExpiredChecks(stage: string, ownerSub: string, days: number): Promise<number> {
  const rows = await sql<{ id: string }>(
    `delete from checks
     where stage = $1 and created_by_sub = $2 and updated_at < now() - ($3::text || ' days')::interval
     returning id`,
    [stage, ownerSub, String(days)],
  );
  return rows.length;
}

export async function listAudit(checkId: string) {
  return sql<{ id: string; kind: string; field: string | null; previous_value: string | null; next_value: string | null; reason: string | null; actor_name: string; created_at: string }>(
    `select id, kind, field, previous_value, next_value, reason, actor_name, created_at::text
     from audit_events where check_id = $1 order by created_at`,
    [checkId],
  );
}

export async function checkDetail(checkId: string, stage: string, ownerSub?: string) {
  const existing = await getCheck(checkId, stage, ownerSub);
  if (!existing) return null;
  if (!existing.master_record) await refreshMasterRecord(checkId, stage, ownerSub);
  const check = await getCheck(checkId, stage, ownerSub);
  if (!check) return null;
  const documents = await listDocuments(checkId);
  const pages = await listPages(checkId);
  const corrections = await sql(
    `select id, document_id, field_path, value, created_by_name, created_at::text
     from corrections where check_id = $1 order by created_at`,
    [checkId],
  );
  const audit = await listAudit(checkId);
  return { check, documents, pages, corrections, audit };
}

async function touch(checkId: string, status: string) {
  await sql(`update checks set status = $2, updated_at = now() where id = $1`, [checkId, status]);
}
