import { randomUUID } from "node:crypto";
import { sql } from "./db";
import { compareShipment } from "./compare";
import { anexoFromPages, applyCorrections, extractionFromPages } from "./extract";
import { renderUpload } from "./pages";
import { readPageImage } from "./reader";
import { pageFromText } from "./text-extract";
import type { CheckResult, DocExtraction, DocRole, PageRead } from "./types";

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
    `select id, check_id, role, filename, mime, byte_size, read_status, extraction_json, error
     from documents where check_id = $1 order by created_at`,
    [checkId],
  );
}

export async function listPages(checkId: string): Promise<PageRow[]> {
  return sql<PageRow>(
    `select id, document_id, check_id, page_number, width, height, read_status, extraction_json, error, text_layer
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
  if (input.bytes.length > 40 * 1024 * 1024) throw new Error("That file is larger than 40 MB.");
  const rendered = await renderUpload(input.bytes, input.mime, input.filename);
  const documentId = randomUUID();
  await sql(
    `insert into documents (id, check_id, role, filename, mime, byte_size, content, read_status)
     values ($1, $2, $3, $4, $5, $6, $7, 'pending')`,
    [documentId, input.checkId, input.role, input.filename, input.mime || "application/octet-stream", input.bytes.length, input.bytes],
  );
  for (const page of rendered) {
    await sql(
      `insert into pages (id, document_id, check_id, page_number, image_jpeg, width, height, text_layer, read_status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')`,
      [randomUUID(), documentId, input.checkId, page.pageNumber, page.jpeg, page.width, page.height, page.textLayer],
    );
  }
  await touch(input.checkId, "reading");
  const docs = await listDocuments(input.checkId);
  const created = docs.find((doc) => doc.id === documentId);
  if (!created) throw new Error("Could not save the upload.");
  return created;
}

export async function deleteDocument(checkId: string, documentId: string, stage: string): Promise<void> {
  const check = await getCheck(checkId, stage);
  if (!check) throw new Error("Check not found.");
  await sql(`delete from pages where document_id = $1 and check_id = $2`, [documentId, checkId]);
  await sql(`delete from documents where id = $1 and check_id = $2`, [documentId, checkId]);
  await sql(`delete from corrections where check_id = $1 and document_id = $2`, [checkId, documentId]);
  await touch(checkId, "draft");
}

export async function readNextPage(checkId: string, stage: string): Promise<{ done: boolean; pageId?: string; error?: string }> {
  const check = await getCheck(checkId, stage);
  if (!check) throw new Error("Check not found.");
  const pending = await sql<PageRow & { role: DocRole; filename: string; image_jpeg: Buffer | Uint8Array }>(
    `select p.id, p.document_id, p.check_id, p.page_number, p.width, p.height, p.read_status,
            p.extraction_json, p.error, p.text_layer, p.image_jpeg, d.role, d.filename
     from pages p join documents d on d.id = p.document_id
     where p.check_id = $1 and p.read_status = 'pending'
     order by d.created_at, p.page_number
     limit 1`,
    [checkId],
  );
  const page = pending[0];
  if (!page) {
    await finishDocuments(checkId);
    return { done: true };
  }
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
    const extraction = await readWithFallback(page, textRead);
    await sql(
      `update pages set read_status = 'read', extraction_json = $2::jsonb, error = null where id = $1`,
      [page.id, JSON.stringify(extraction)],
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read this page.";
    await sql(
      `update pages set read_status = 'error', error = $2 where id = $1`,
      [page.id, message.slice(0, 500)],
    );
    await finishDocuments(checkId);
    await touch(checkId, "needs_look");
    return { done: false, pageId: page.id, error: message };
  }
  const left = await sql<{ n: string }>(
    `select count(*)::text as n from pages where check_id = $1 and read_status = 'pending'`,
    [checkId],
  );
  if (left[0]?.n === "0") await finishDocuments(checkId);
  else await touch(checkId, "reading");
  return { done: left[0]?.n === "0", pageId: page.id };
}

async function readWithFallback(
  page: PageRow & { role: DocRole; filename: string; image_jpeg: Buffer | Uint8Array },
  textRead: PageRead | null,
): Promise<PageRead> {
  if (textRead && !textMissingField(textRead, page.role)) return textRead;
  try {
    const vision = await readPageImage({
      jpeg: Buffer.isBuffer(page.image_jpeg) ? page.image_jpeg : Buffer.from(page.image_jpeg),
      pageNumber: page.page_number,
      pageId: page.id,
      documentId: page.document_id,
      roleHint: page.role,
      filename: page.filename,
    });
    return textRead ? fillMissing(textRead, vision) : vision;
  } catch (error) {
    if (textRead && (textRead.awbNumber || textRead.permitNumber || textRead.pets[0]?.microchip)) return textRead;
    throw error;
  }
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

function fillMissing(text: PageRead, vision: PageRead): PageRead {
  const merged: PageRead = { ...vision };
  const keys: (keyof PageRead)[] = [
    "certificateNumber", "awbNumber", "departureDate", "arrivalDate", "departureAirport",
    "destinationAirport", "destinationCountry", "consignee", "consignor", "owner",
    "permitNumber", "permitValidFrom", "permitValidUntil", "permitPort",
  ];
  for (const key of keys) {
    const textValue = text[key];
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
  merged.notes = [text.notes, vision.notes].filter(Boolean).join(" ");
  return merged;
}

async function finishDocuments(checkId: string) {
  const docs = await listDocuments(checkId);
  for (const doc of docs) {
    const pages = await sql<{ id: string; page_number: number; read_status: string; extraction_json: PageRead | null; error: string | null }>(
      `select id, page_number, read_status, extraction_json, error from pages where document_id = $1 order by page_number`,
      [doc.id],
    );
    const reads = pages.map((page) => page.extraction_json).filter((page): page is PageRead => Boolean(page));
    const failed = pages.filter((page) => page.read_status !== "read");
    const extraction = extractionFromPages(doc.id, doc.role, doc.filename, reads);
    if (failed.length) {
      extraction.unreadablePages.push(...failed.map((page) => page.page_number));
    }
    const pending = pages.some((page) => page.read_status === "pending");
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
  const result = compareShipment({ destination: check.destination, documents: extractions });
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
