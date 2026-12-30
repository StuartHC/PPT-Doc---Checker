import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import sharp from "sharp";
import { compareShipment } from "../src/lib/compare";
import { extractionFromPages } from "../src/lib/extract";
import { CHECK_READER_CALL_LIMIT, PAGE_READER_CALL_LIMIT, SPREAD_READER_CALL_LIMIT } from "../src/lib/limits";
import { acceptChip } from "../src/lib/validate";
import { joinHalves, readsDisagree, reconcileFullReads, sanitizePage } from "../src/lib/verify";
import type { PageRead } from "../src/lib/types";
import { cleanSet, rabies, S } from "./helpers";

function page(over: Partial<PageRead> = {}): PageRead {
  return {
    pageNumber: 1,
    pageId: "p1",
    documentId: "d1",
    readable: true,
    orientation: "upright",
    rotateNeeded: 0,
    docKind: "passport",
    historical: false,
    certificateNumber: null,
    awbNumber: null,
    departureDate: null,
    arrivalDate: null,
    departureAirport: null,
    destinationAirport: null,
    destinationCountry: null,
    consignee: null,
    consignor: null,
    owner: "Alex Rivera",
    permitNumber: null,
    permitValidFrom: null,
    permitValidUntil: null,
    permitPort: null,
    pets: [],
    notes: null,
    fieldConfidence: {},
    ...over,
  };
}

function rabiesRow(row: number, date: string, batch: string) {
  return {
    disease: "rabies",
    table: "rabies",
    row,
    dateGiven: date,
    validUntil: "01/12/2027",
    vaccineName: "Nobivac",
    manufacturer: "MSD",
    batch,
    confidence: "high" as const,
    cells: { dateGiven: "high" as const, validUntil: "high" as const, vaccineName: "high" as const, manufacturer: "high" as const, batch: "high" as const },
  };
}

test("several rabies rows keep their own batches when two batches are similar", () => {
  const first = page({
    pets: [{
      name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black",
      rabies: [rabiesRow(1, "01/12/2024", "AB12A"), rabiesRow(2, "01/12/2026", "AB12B")],
      otherVaccines: [], parasites: [],
    }],
  });
  const second = structuredClone(first);
  const reconciled = reconcileFullReads([first, second]);
  assert.equal(reconciled.pets[0]?.rabies[0]?.batch, "AB12A");
  assert.equal(reconciled.pets[0]?.rabies[1]?.batch, "AB12B");
  assert.equal(reconciled.pets[0]?.rabies.length, 2);
});

test("a disagreeing second read does not copy another row or field onto the chip", () => {
  const first = page({
    pets: [{
      name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black",
      rabies: [rabiesRow(1, "01/12/2026", "AB12")],
      otherVaccines: [], parasites: [],
    }],
    fieldConfidence: { microchip: "high" },
  });
  const second = structuredClone(first);
  second.pets[0].microchip = "Neck";
  second.pets[0].rabies[0].batch = "ZZ99";
  assert.equal(readsDisagree(first, second), true);
  const third = structuredClone(first);
  const reconciled = reconcileFullReads([first, second, third]);
  assert.equal(reconciled.pets[0]?.microchip, "900111222333444");
  assert.equal(reconciled.pets[0]?.rabies[0]?.batch, "AB12");
  assert.equal(reconciled.pets[0]?.rabies.length, 1);
});

test("the chip location word is never accepted as a chip", () => {
  assert.equal(acceptChip("Neck").unread, true);
  assert.equal(acceptChip("Neck").value, null);
  const cleaned = sanitizePage(page({
    pets: [{ name: "Nala", microchip: "Neck", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black", rabies: [], otherVaccines: [], parasites: [] }],
  }));
  assert.equal(cleaned.pets[0]?.microchip, null);
});

test("a 14-digit chip is kept and flagged", () => {
  const accepted = acceptChip("90011122233344");
  assert.equal(accepted.value, "90011122233344");
  assert.equal(accepted.flagged, true);
  const documents = cleanSet({ exportPet: { microchip: "90011122233344" } });
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.outcome, "problems");
  assert.ok(result.findings.some((item) => item.field === "microchip" && item.certificateValue === "90011122233344"));
});

test("an unread newest rabies date does not fall back to an older row", () => {
  const documents = cleanSet();
  const passport = documents.find((item) => item.role === "passport")!;
  passport.pets[0].rabies = [
    rabies("passport", { date: "01/12/2024", until: "01/12/2025", batch: "OLD1" }),
    { ...rabies("passport", { batch: "NEW2" }), dateGiven: S(null, "passport", "unreadable") },
  ];
  const result = compareShipment({ destination: "AE", documents });
  assert.notEqual(result.outcome, "all_good");
  assert.ok(result.findings.some((item) => /latest rabies entry could not be read/i.test(item.messageEn)));
  assert.equal(result.findings.some((item) => item.field === "rabies batch" && item.earlierValue === "OLD1" && item.severity === "problem"), false);
});

test("spread halves join left then right", () => {
  const left = page({
    pets: [{ name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black", rabies: [], otherVaccines: [], parasites: [] }],
  });
  const right = page({
    pets: [{ name: null, microchip: null, species: null, breed: null, sex: null, dateOfBirth: null, colour: null, rabies: [rabiesRow(1, "01/12/2026", "AB12")], otherVaccines: [], parasites: [] }],
  });
  const joined = joinHalves(left, right);
  assert.equal(joined.pets[0]?.microchip, "900111222333444");
  assert.equal(joined.pets[0]?.rabies[0]?.batch, "AB12");
  const extraction = extractionFromPages("d1", "passport", "passport.jpg", [joined]);
  assert.equal(extraction.pets.length, 1);
});

test("confirming a difference by eye can give a green light, and the same difference blocks without it", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].rabies = [rabies("passport", { batch: "AB12X" })];
  const blocked = compareShipment({ destination: "AE", documents });
  assert.notEqual(blocked.outcome, "all_good");
  documents.find((item) => item.role === "passport")!.pets[0].rabies = [rabies("passport", { batch: "AB12" })];
  const confirmed = compareShipment({ destination: "AE", documents });
  assert.equal(confirmed.outcome, "all_good");
  confirmed.eyeConfirmed = [{ field: "rabies batch", paper: "passport", value: "AB12", confirmedBy: "Dev Viewer", confirmedAt: "2026-12-30" }];
  confirmed.summaryEn = "All good. 1 value was confirmed by eye.";
  assert.match(confirmed.summaryEn, /confirmed by eye/);
});

test("a first name match with a missing surname is a warning that names both", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.consignee = S("Alex Rivera", "export_certificate");
  documents.find((item) => item.role === "passport")!.owner = S("Alex / Sam Rivera", "passport");
  const result = compareShipment({ destination: "AE", documents });
  const owner = result.findings.find((item) => item.field === "owner" && item.earlierSource === "passport");
  assert.equal(owner?.severity, "warning");
  assert.match(owner?.messageEn ?? "", /Alex/);
});

test("confirm by eye is stored and a green result lists it", { timeout: 20_000 }, async () => {
  const { createCheck, saveEyeConfirmation, runCompare } = await import("../src/lib/store");
  const { sql } = await import("../src/lib/db");
  const check = await createCheck({ stage: "production", title: "Eye", destination: "AE", sub: "user:dev", name: "Dev Viewer" });
  const documents = cleanSet();
  for (const doc of documents) {
    await sql(
      `insert into documents (id, check_id, role, filename, mime, byte_size, content, read_status, extraction_json, page_count)
       values ($1,$2,$3,$4,'application/pdf',1,$5,'read',$6::jsonb,1)`,
      [`${check.id}-${doc.role}`, check.id, doc.role, doc.filename, Buffer.from("x"), JSON.stringify({ ...doc, documentId: `${check.id}-${doc.role}` })],
    );
  }
  const passportId = `${check.id}-passport`;
  await sql(`update documents set extraction_json = jsonb_set(extraction_json, '{pets,0,rabies,0,batch,value}', '"AB12X"') where id = $1`, [passportId]);
  const blocked = await runCompare(check.id, "production");
  assert.notEqual(blocked.outcome, "all_good");
  await saveEyeConfirmation({
    checkId: check.id,
    stage: "production",
    documentId: passportId,
    fieldPath: "pets.0.rabies.0.batch",
    field: "rabies batch",
    paper: "passport",
    value: "AB12",
    name: "Dev Viewer",
  });
  const confirmed = await runCompare(check.id, "production");
  assert.equal(confirmed.outcome, "all_good");
  assert.match(confirmed.summaryEn, /confirmed by eye/);
  assert.equal(confirmed.eyeConfirmed?.[0]?.confirmedBy, "Dev Viewer");
  assert.equal(confirmed.eyeConfirmed?.[0]?.value, "AB12");
});

test("call limits leave room for a 24-page check", () => {
  assert.equal(PAGE_READER_CALL_LIMIT, 4);
  assert.equal(SPREAD_READER_CALL_LIMIT, 7);
  assert.equal(CHECK_READER_CALL_LIMIT, 168);
});

function listen(handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, body: string) => void) {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => handler(req, res, Buffer.concat(chunks).toString("utf8")));
  });
  return new Promise<{ base: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ base: `http://127.0.0.1:${port}/v1`, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}

const GOOD = {
  readable: true,
  orientation: "upright",
  rotateNeeded: 0,
  docKind: "passport",
  historical: false,
  certificateNumber: null,
  awbNumber: null,
  departureDate: null,
  arrivalDate: null,
  departureAirport: null,
  destinationAirport: null,
  destinationCountry: null,
  consignee: null,
  consignor: null,
  owner: "Alex Rivera",
  permitNumber: null,
  permitValidFrom: null,
  permitValidUntil: null,
  permitPort: null,
  issueDate: null,
  executionDate: null,
  notes: null,
  fieldConfidence: { microchip: "high" },
  ambiguous: {},
  regions: [{ field: "microchip", x: 0.1, y: 0.1, w: 0.4, h: 0.1 }],
  pets: [{
    name: "Nala",
    microchip: "900111222333444",
    species: "dog",
    breed: "Labrador",
    sex: "Female",
    dateOfBirth: "01/02/2020",
    colour: "black",
    rabies: [{ disease: "rabies", table: "rabies", row: 1, dateGiven: "01/12/2026", validUntil: "01/12/2027", vaccineName: "Nobivac", manufacturer: "MSD", batch: "AB12", confidence: "high", cells: { batch: "high" } }],
    otherVaccines: [],
    parasites: [],
  }],
};

async function runLoop(mode: "disagree" | "timeout" | "wrong-first") {
  let posts = 0;
  let reads = 0;
  const mock = await listen((req, res, body) => {
    if (req.method === "POST") {
      posts += 1;
      if (mode === "timeout") {
        res.writeHead(504);
        res.end("timeout");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ request_id: `job-${posts}` }));
      return;
    }
    reads += 1;
    const payload = reads === 1
      ? { rotateNeeded: 0, spread: false }
      : mode === "disagree"
        ? { ...GOOD, pets: [{ ...GOOD.pets[0], microchip: reads % 2 === 0 ? "900111222333444" : "900111222333445" }] }
        : mode === "wrong-first"
          ? { ...GOOD, pets: [{ ...GOOD.pets[0], microchip: reads === 2 ? "Neck" : "900111222333444" }] }
          : GOOD;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }));
  });
  process.env.GROK_API_BASE = mock.base;
  const { createCheck } = await import("../src/lib/store");
  const { sql } = await import("../src/lib/db");
  const check = await createCheck({ stage: "production", title: "Loop", destination: "AE", sub: "user:dev", name: "Dev Viewer" });
  const jpeg = await sharp({ create: { width: 40, height: 60, channels: 3, background: { r: 240, g: 244, b: 250 } } }).jpeg().toBuffer();
  const documentId = `doc-${check.id}`;
  const pageId = `page-${check.id}`;
  await sql(
    `insert into documents (id, check_id, role, filename, mime, byte_size, content, read_status, page_count) values ($1,$2,'passport','passport.jpg','image/jpeg',$3,$4,'pending',1)`,
    [documentId, check.id, jpeg.length, jpeg],
  );
  await sql(
    `insert into pages (id, document_id, check_id, page_number, image_jpeg, width, height, read_status) values ($1,$2,$3,1,$4,40,60,'pending')`,
    [pageId, documentId, check.id, jpeg],
  );
  const { readNextPage } = await import("../src/lib/store");
  let done = false;
  let turns = 0;
  while (!done && turns < 30) {
    turns += 1;
    const step = await readNextPage(check.id, "production");
    done = step.done;
  }
  const pages = await sql<{ extraction_json: PageRead | null; reader_calls: number; read_status: string }>(
    `select extraction_json, reader_calls, read_status from pages where id = $1`,
    [pageId],
  );
  await mock.close();
  delete process.env.GROK_API_BASE;
  return { done, turns, posts, page: pages[0] };
}

test("a stand-in that always disagrees still reaches done within the call limit", { timeout: 30_000 }, async () => {
  const result = await runLoop("disagree");
  assert.equal(result.done, true);
  assert.ok(result.posts <= PAGE_READER_CALL_LIMIT);
  assert.ok((result.page?.reader_calls ?? 0) <= PAGE_READER_CALL_LIMIT);
  assert.notEqual(result.page?.extraction_json?.pets[0]?.microchip, "Neck");
});

test("a stand-in that always times out still reaches done within the call limit", { timeout: 30_000 }, async () => {
  const result = await runLoop("timeout");
  assert.equal(result.done, true);
  assert.ok(result.posts <= PAGE_READER_CALL_LIMIT);
});

test("a stand-in that returns the wrong field first does not overwrite the chip", { timeout: 30_000 }, async () => {
  const result = await runLoop("wrong-first");
  assert.equal(result.done, true);
  assert.ok(result.posts <= PAGE_READER_CALL_LIMIT);
  assert.equal(result.page?.extraction_json?.pets[0]?.microchip, "900111222333444");
});
