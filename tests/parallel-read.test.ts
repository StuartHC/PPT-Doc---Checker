import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import sharp from "sharp";

const GOOD = {
  readable: true,
  orientation: "upright",
  rotateNeeded: 0,
  spread: false,
  docKind: "other",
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
  fieldConfidence: {},
  ambiguous: {},
  regions: [],
  pets: [],
};

test("two ready pages are read at the same time, and the reader is asked for temperature 0", { timeout: 20_000 }, async () => {
  let active = 0;
  let maxActive = 0;
  let temperature: number | null = null;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { temperature?: number };
      if (typeof body.temperature === "number") temperature = body.temperature;
      active += 1;
      maxActive = Math.max(maxActive, active);
      setTimeout(() => {
        active -= 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(GOOD) } }] }));
      }, 400);
    });
  });
  const base = await new Promise<string>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve(`http://127.0.0.1:${port}/v1`);
    });
  });
  process.env.GROK_API_BASE = base;
  const { createCheck, readNextPage } = await import("../src/lib/store");
  const { sql } = await import("../src/lib/db");
  const check = await createCheck({ stage: "production", title: "Parallel", destination: "AE", sub: "user:dev", name: "Dev Viewer" });
  const jpeg = await sharp({ create: { width: 40, height: 60, channels: 3, background: { r: 240, g: 244, b: 250 } } }).jpeg().toBuffer();
  for (let index = 1; index <= 2; index++) {
    const documentId = `par-${check.id}-${index}`;
    await sql(
      `insert into documents (id, check_id, role, filename, mime, byte_size, content, read_status, page_count) values ($1,$2,'other',$3,'image/jpeg',$4,$5,'pending',1)`,
      [documentId, check.id, `page-${index}.jpg`, jpeg.length, jpeg],
    );
    await sql(
      `insert into pages (id, document_id, check_id, page_number, image_jpeg, width, height, read_status) values ($1,$2,$3,1,$4,40,60,'pending')`,
      [`par-page-${check.id}-${index}`, documentId, check.id, jpeg],
    );
  }
  const started = Date.now();
  await readNextPage(check.id, "production");
  const elapsed = Date.now() - started;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  delete process.env.GROK_API_BASE;
  assert.equal(maxActive, 2);
  assert.equal(temperature, 0);
  assert.ok(elapsed < 750, `expected overlapping reads, took ${elapsed} ms`);
});
