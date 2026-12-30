import { createHash } from "node:crypto";
import { UPLOAD_CHUNK_BYTES, chunkCount } from "./limits";

export function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function splitChunks(bytes: Buffer, chunkBytes = UPLOAD_CHUNK_BYTES): Buffer[] {
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
    chunks.push(bytes.subarray(offset, Math.min(bytes.length, offset + chunkBytes)));
  }
  return chunks;
}

export function assembleChunks(chunks: { index: number; bytes: Buffer }[], expectedCount: number, expectedSize: number): Buffer {
  if (chunks.length !== expectedCount) {
    throw new Error("The upload is incomplete.");
  }
  const ordered = [...chunks].sort((a, b) => a.index - b.index);
  for (let index = 0; index < expectedCount; index++) {
    if (ordered[index]?.index !== index) throw new Error("The upload is incomplete.");
  }
  const assembled = Buffer.concat(ordered.map((chunk) => chunk.bytes));
  if (assembled.length !== expectedSize) throw new Error("The uploaded file size does not match.");
  return assembled;
}

export function expectedChunkCount(byteSize: number): number {
  return chunkCount(byteSize);
}
