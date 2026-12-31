import assert from "node:assert/strict";
import test from "node:test";
import { compareShipment } from "../src/lib/compare";
import { HOST_BODY_LIMIT_BYTES, UPLOAD_CHUNK_BYTES, chunkFitsHostLimit } from "../src/lib/limits";
import { alreadyReadIds, nextUnreadPage, reclaimable } from "../src/lib/resume";
import { assembleChunks, expectedChunkCount, sha256Hex, splitChunks } from "../src/lib/upload-chunks";
import { cleanSet } from "./helpers";

test("upload chunks stay under the hosted 4.5 MB request limit", () => {
  assert.equal(chunkFitsHostLimit(UPLOAD_CHUNK_BYTES), true);
  assert.ok(UPLOAD_CHUNK_BYTES < HOST_BODY_LIMIT_BYTES);
  const file = Buffer.alloc(5_100_000, 7);
  const chunks = splitChunks(file);
  assert.equal(chunks.length, expectedChunkCount(file.length));
  assert.ok(chunks.every((chunk) => chunk.length <= UPLOAD_CHUNK_BYTES));
  assert.ok(chunks.every((chunk) => chunk.length < HOST_BODY_LIMIT_BYTES));
  const assembled = assembleChunks(chunks.map((bytes, index) => ({ index, bytes })), chunks.length, file.length);
  assert.equal(assembled.length, file.length);
  assert.equal(sha256Hex(assembled), sha256Hex(file));
});

test("a 40 MB file is split into host-safe parts and rebuilt exactly", () => {
  const file = Buffer.alloc(40 * 1024 * 1024, 3);
  const chunks = splitChunks(file);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunkFitsHostLimit(chunk.length)));
  const assembled = assembleChunks(
    chunks.map((bytes, index) => ({ index, bytes: Buffer.from(bytes) })),
    chunks.length,
    file.length,
  );
  assert.equal(sha256Hex(assembled), sha256Hex(file));
});

test("an interrupted read resumes at the first page that is not already read", () => {
  const pages = [
    { id: "p1", read_status: "read" },
    { id: "p2", read_status: "read" },
    { id: "p3", read_status: "reading", read_started_at: new Date(Date.now() - 40_000).toISOString() },
    { id: "p4", read_status: "pending" },
  ];
  assert.deepEqual(alreadyReadIds(pages), ["p1", "p2"]);
  assert.equal(reclaimable(pages[2]!), true);
  assert.equal(nextUnreadPage(pages)?.id, "p3");
});

test("a page left reading after a cut-off request is resumed, and pages already read stay read", () => {
  const pages = [
    { id: "p1", read_status: "read" },
    { id: "p2", read_status: "reading", read_started_at: new Date().toISOString() },
    { id: "p3", read_status: "pending" },
  ];
  const resumed = pages.map((page) => page.read_status === "reading" ? { ...page, read_status: "pending" } : page);
  assert.deepEqual(alreadyReadIds(resumed), ["p1"]);
  assert.equal(nextUnreadPage(resumed)?.id, "p2");
});

test("an uploaded paper that has not been read is not reported as missing", () => {
  const documents = cleanSet().filter((item) => item.role !== "passport");
  const result = compareShipment({
    destination: "AE",
    documents,
    uploaded: [{ role: "passport", read: false, filename: "passport.pdf" }],
  });
  assert.equal(result.outcome, "needs_look");
  assert.ok(result.findings.some((item) => /passport\.pdf/i.test(item.messageEn) && /still need to be read|still needs to be read/i.test(item.messageEn)));
  assert.equal(result.findings.some((item) => item.field === "passport" && /missing/.test(item.messageEn)), false);
});
