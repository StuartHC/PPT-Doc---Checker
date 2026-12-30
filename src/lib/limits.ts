/** Hosted request bodies are rejected above 4.5 MB. Keep every upload chunk well under that. */
export const HOST_BODY_LIMIT_BYTES = 4_500_000;
export const UPLOAD_CHUNK_BYTES = 1_000_000;
export const MAX_FILE_BYTES = 40 * 1024 * 1024;

/** Hosted requests that run too long are cut off around 30 seconds. Finish earlier and resume. */
export const HOST_REQUEST_BUDGET_MS = 30_000;
export const READ_REQUEST_BUDGET_MS = 20_000;
export const DEFERRED_START_BUDGET_MS = 15_000;
export const DEFERRED_POLL_BUDGET_MS = 10_000;
export const READ_PARALLEL = 3;

export function chunkCount(byteSize: number, chunkBytes = UPLOAD_CHUNK_BYTES): number {
  if (byteSize <= 0) return 0;
  return Math.ceil(byteSize / chunkBytes);
}

export function chunkFitsHostLimit(chunkBytes: number, limit = HOST_BODY_LIMIT_BYTES): boolean {
  return chunkBytes > 0 && chunkBytes < limit;
}
