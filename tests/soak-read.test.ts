import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import sharp from "sharp";

const PAGE = {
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

const soak = process.env.SOAK === "1" ? test : test.skip;

soak("20 pages finish with random reader latency and a 10% reader 504 rate", { timeout: 45 * 60_000 }, async () => {
  const jobs = new Map<string, { readyAt: number }>();
  let posts = 0;
  let start504 = 0;
  let poll504 = 0;
  const mock = await listen((req, res) => {
    if (Math.random() < 0.1) {
      if (req.method === "POST") start504 += 1;
      else poll504 += 1;
      res.writeHead(504);
      res.end("gateway");
      return;
    }
    if (req.method === "POST") {
      posts += 1;
      const id = `soak-${posts}`;
      const latency = 5_000 + Math.floor(Math.random() * 85_001);
      jobs.set(id, { readyAt: Date.now() + latency });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ request_id: id }));
      return;
    }
    const id = decodeURIComponent(req.url?.split("/").pop() ?? "");
    const job = jobs.get(id);
    if (!job || Date.now() < job.readyAt) {
      res.writeHead(202);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(PAGE) } }] }));
  });
  process.env.GROK_API_BASE = mock.base;
  const { createCheck, readNextPage, listPages } = await import("../src/lib/store");
  const { sql } = await import("../src/lib/db");
  const check = await createCheck({ stage: "production", title: "Soak", destination: "AE", sub: "user:dev", name: "Dev Viewer" });
  const jpeg = await sharp({ create: { width: 48, height: 64, channels: 3, background: { r: 236, g: 240, b: 246 } } }).jpeg().toBuffer();
  for (let index = 1; index <= 20; index++) {
    const documentId = `soak-doc-${check.id}-${index}`;
    await sql(
      `insert into documents (id, check_id, role, filename, mime, byte_size, content, read_status, page_count) values ($1,$2,'passport',$3,'image/jpeg',$4,$5,'pending',1)`,
      [documentId, check.id, `passport-${index}.jpg`, jpeg.length, jpeg],
    );
    await sql(
      `insert into pages (id, document_id, check_id, page_number, image_jpeg, width, height, read_status) values ($1,$2,$3,1,$4,48,64,'pending')`,
      [`soak-page-${check.id}-${index}`, documentId, check.id, jpeg],
    );
  }

  const started = Date.now();
  let done = false;
  let turns = 0;
  let maxRouteMs = 0;
  while (!done && turns < 4000) {
    turns += 1;
    const stepStarted = Date.now();
    const step = await readNextPage(check.id, "production");
    maxRouteMs = Math.max(maxRouteMs, Date.now() - stepStarted);
    done = step.done;
    if (!done) await new Promise((resolve) => setTimeout(resolve, 400));
  }
  const elapsed = Date.now() - started;
  const pages = await listPages(check.id);
  const calls = await sql<{ reader_calls: number }>(`select reader_calls from pages where check_id = $1`, [check.id]);
  const paid = calls.reduce((sum, row) => sum + Number(row.reader_calls ?? 0), 0);
  const stuck = pages.filter((page) => page.read_status !== "read");
  await mock.close();
  delete process.env.GROK_API_BASE;

  const report = {
    pages: pages.length,
    read: pages.filter((page) => page.read_status === "read").length,
    stuck: stuck.length,
    paidCalls: paid,
    acceptedStarts: posts,
    start504,
    poll504,
    turns,
    maxRouteMs,
    elapsedMs: elapsed,
  };
  console.log(JSON.stringify({ event: "soak_read", ...report }));
  assert.equal(done, true);
  assert.equal(stuck.length, 0);
  assert.ok(maxRouteMs < 15_000, `a read step took ${maxRouteMs} ms`);
  assert.ok(paid <= 40 + start504 + 4, `paid calls ${paid} exceeded 2 per page plus start retries`);
  assert.ok(paid >= 40, `paid calls ${paid} were fewer than the two reads each passport page needs`);
});
