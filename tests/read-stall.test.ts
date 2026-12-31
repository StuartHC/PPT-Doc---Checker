import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import sharp from "sharp";
import type { PageRead } from "../src/lib/types";

const GOOD = {
  readable: true,
  orientation: "upright",
  rotateNeeded: 0,
  spread: false,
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
  notes: null,
  fieldConfidence: { microchip: "high" },
  ambiguous: {},
  regions: [],
  pets: [{
    name: "Nala",
    microchip: "900111222333444",
    species: "dog",
    breed: "Labrador",
    sex: "Female",
    dateOfBirth: "01/02/2020",
    colour: "black",
    rabies: [],
    otherVaccines: [],
    parasites: [],
  }],
};

function listen(handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void) {
  const server = createServer((req, res) => {
    req.on("data", () => undefined);
    req.on("end", () => handler(req, res));
  });
  return new Promise<{ base: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ base: `http://127.0.0.1:${port}/v1`, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}

test("a stand-in with slow and stuck jobs still finishes every page", { timeout: 30_000 }, async () => {
  process.env.READ_STUCK_MS = "20";
  const polls = new Map<string, number>();
  let posts = 0;
  const mock = await listen((req, res) => {
    if (req.method === "POST") {
      posts += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ request_id: `job-${posts}` }));
      return;
    }
    const id = decodeURIComponent(req.url?.split("/").pop() ?? "");
    const seen = (polls.get(id) ?? 0) + 1;
    polls.set(id, seen);
    const jobNumber = Number(id.replace("job-", ""));
    if (jobNumber === 2 && seen < 4) {
      res.writeHead(202);
      res.end();
      return;
    }
    if (jobNumber === 3) {
      res.writeHead(202);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(GOOD) } }] }));
  });
  process.env.GROK_API_BASE = mock.base;
  const { createCheck, readNextPage } = await import("../src/lib/store");
  const { sql } = await import("../src/lib/db");
  const check = await createCheck({ stage: "production", title: "Stall", destination: "AE", sub: "user:dev", name: "Dev Viewer" });
  const jpeg = await sharp({ create: { width: 40, height: 60, channels: 3, background: { r: 240, g: 244, b: 250 } } }).jpeg().toBuffer();
  for (let index = 1; index <= 4; index++) {
    const documentId = `doc-${check.id}-${index}`;
    await sql(
      `insert into documents (id, check_id, role, filename, mime, byte_size, content, read_status, page_count) values ($1,$2,'other',$3,'image/jpeg',$4,$5,'pending',1)`,
      [documentId, check.id, `page-${index}.jpg`, jpeg.length, jpeg],
    );
    await sql(
      `insert into pages (id, document_id, check_id, page_number, image_jpeg, width, height, read_status) values ($1,$2,$3,1,$4,40,60,'pending')`,
      [`page-${check.id}-${index}`, documentId, check.id, jpeg],
    );
  }
  let done = false;
  let turns = 0;
  while (!done && turns < 80) {
    turns += 1;
    const step = await readNextPage(check.id, "production");
    done = step.done;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  const pages = await sql<{ read_status: string; extraction_json: PageRead | null; read_error_type: string | null }>(
    `select read_status, extraction_json, read_error_type from pages where check_id = $1 order by id`,
    [check.id],
  );
  await mock.close();
  delete process.env.GROK_API_BASE;
  delete process.env.READ_STUCK_MS;
  assert.equal(done, true);
  assert.equal(pages.length, 4);
  assert.ok(pages.every((page) => page.read_status === "read" || page.read_status === "error"));
  assert.ok(pages.some((page) => page.read_status === "read"));
  assert.ok(pages.some((page) => page.read_error_type === "stuck" || page.read_status === "read"));
});
