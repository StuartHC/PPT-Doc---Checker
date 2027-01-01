/** Hosted request bodies are rejected above 4.5 MB. Keep every upload chunk well under that. */
export const HOST_BODY_LIMIT_BYTES = 4_500_000;
export const UPLOAD_CHUNK_BYTES = 1_000_000;
export const MAX_FILE_BYTES = 40 * 1024 * 1024;

/** Hosted requests that run too long are cut off around 30 seconds. Finish earlier and resume. */
export const HOST_REQUEST_BUDGET_MS = 30_000;
export const READ_REQUEST_BUDGET_MS = 26_000;
export const DEFERRED_START_BUDGET_MS = 8_000;
export const DEFERRED_POLL_BUDGET_MS = 4_000;
export const SYNC_READ_BUDGET_MS = 120_000;
export const READ_PARALLEL = 24;
export const READ_STALE_MS = 150_000;
export const DEFERRED_STUCK_MS = 240_000;

/** Hard caps. A page may use more than 4 calls only when it is a two-page spread read as halves. */
export const PAGE_READER_CALL_LIMIT = 4;
export const SPREAD_READER_CALL_LIMIT = 7;
export const CHECK_READER_CALL_LIMIT = 168;
export const MAX_CHECKS_PER_VIEWER = 200;
export const MAX_DOCUMENTS_PER_CHECK = 30;
export const RETENTION_DAYS = 365;
export const PAGE_TIMEOUT_ALLOWANCE = 2;

export function pageCallLimit(spread: boolean): number {
  return spread ? SPREAD_READER_CALL_LIMIT : PAGE_READER_CALL_LIMIT;
}

export function chunkCount(byteSize: number, chunkBytes = UPLOAD_CHUNK_BYTES): number {
  if (byteSize <= 0) return 0;
  return Math.ceil(byteSize / chunkBytes);
}

export function chunkFitsHostLimit(chunkBytes: number, limit = HOST_BODY_LIMIT_BYTES): boolean {
  return chunkBytes > 0 && chunkBytes < limit;
}
