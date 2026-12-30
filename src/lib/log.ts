const SECRETISH = /(bearer\s+[a-z0-9._\-]+|xai-[a-z0-9]+|api[_-]?key)/gi;

export function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "unknown error";
  return message.replace(SECRETISH, "[redacted]").slice(0, 240);
}

export function logEvent(event: string, fields: Record<string, string | number | boolean | null | undefined>) {
  const safe: Record<string, string | number | boolean | null> = { event };
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    safe[key] = typeof value === "string" ? value.replace(SECRETISH, "[redacted]").slice(0, 240) : value;
  }
  console.info(JSON.stringify(safe));
}
