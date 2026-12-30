import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import sharp from "sharp";
import { pollDeferredRead, startDeferredRead } from "../src/lib/reader";

async function sampleJpeg() {
  return sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 240, g: 244, b: 250 } } }).jpeg().toBuffer();
}

const PAGE = {
  readable: true,
  orientation: "upright",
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
  owner: null,
  permitNumber: null,
  permitValidFrom: null,
  permitValidUntil: null,
  permitPort: null,
  notes: null,
  fieldConfidence: { microchip: "high" },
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
  const server = createServer(handler);
  return new Promise<{ base: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        base: `http://127.0.0.1:${port}/v1`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

test("a deferred read can finish after 90 seconds without restarting", { timeout: 120_000 }, async () => {
  const startedAt = Date.now();
  let starts = 0;
  const mock = await listen((req, res) => {
    if (req.method === "POST") {
      starts += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ request_id: "job-slow" }));
      return;
    }
    if (Date.now() - startedAt < 90_000) {
      res.writeHead(202);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(PAGE) } }] }));
  });
  process.env.GROK_API_BASE = mock.base;
  try {
    const jpeg = await sampleJpeg();
    const args = { jpeg, pageNumber: 1, pageId: "p1", documentId: "d1", roleHint: "passport", filename: "passport.jpg" };
    const start = Date.now();
    const job = await startDeferredRead(args);
    assert.ok(Date.now() - start < 30_000);
    assert.equal(job.requestId, "job-slow");
    let ready = false;
    while (Date.now() - start < 110_000) {
      const pollStart = Date.now();
      const polled = await pollDeferredRead(job.requestId, args);
      assert.ok(Date.now() - pollStart < 30_000);
      if (polled.ready) {
        assert.equal(polled.page.pets[0]?.microchip, "900111222333444");
        ready = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    assert.equal(ready, true);
    assert.equal(starts, 1);
    assert.ok(Date.now() - start >= 90_000);
  } finally {
    delete process.env.GROK_API_BASE;
    await mock.close();
  }
});

test("a deferred read that fails once can succeed on the next poll", async () => {
  let polls = 0;
  const mock = await listen((req, res) => {
    if (req.method === "POST") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ request_id: "job-flaky" }));
      return;
    }
    polls += 1;
    if (polls === 1) {
      res.writeHead(500);
      res.end("temporary");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(PAGE) } }] }));
  });
  process.env.GROK_API_BASE = mock.base;
  try {
    const args = { jpeg: await sampleJpeg(), pageNumber: 1, pageId: "p1", documentId: "d1", roleHint: "passport", filename: "passport.jpg" };
    const job = await startDeferredRead(args);
    await assert.rejects(() => pollDeferredRead(job.requestId, args));
    const second = await pollDeferredRead(job.requestId, args);
    assert.equal(second.ready, true);
  } finally {
    delete process.env.GROK_API_BASE;
    await mock.close();
  }
});

test("a deferred read error keeps the API status and does not include the response body", async () => {
  const mock = await listen((req, res) => {
    if (req.method === "POST") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ request_id: "job-error" }));
      return;
    }
    res.writeHead(503);
    res.end("secret document text");
  });
  process.env.GROK_API_BASE = mock.base;
  try {
    const args = { jpeg: await sampleJpeg(), pageNumber: 2, pageId: "p2", documentId: "d1", roleHint: "cvs", filename: "cvs.jpg" };
    const job = await startDeferredRead(args);
    await assert.rejects(
      () => pollDeferredRead(job.requestId, args),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /503/);
        assert.equal(error.message.includes("secret document text"), false);
        return true;
      },
    );
  } finally {
    delete process.env.GROK_API_BASE;
    await mock.close();
  }
});
