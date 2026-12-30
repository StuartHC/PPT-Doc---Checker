export interface ResumePage {
  id: string;
  read_status: string;
  read_started_at?: string | null;
}

export function reclaimable(page: ResumePage, now = Date.now(), leaseMs = 35_000): boolean {
  if (page.read_status !== "reading") return false;
  if (!page.read_started_at) return true;
  const started = Date.parse(page.read_started_at);
  if (Number.isNaN(started)) return true;
  return now - started >= leaseMs;
}

export function nextUnreadPage<T extends ResumePage>(pages: T[]): T | null {
  return pages.find((page) => page.read_status === "pending" || page.read_status === "reading") ?? null;
}

export function alreadyReadIds(pages: ResumePage[]): string[] {
  return pages.filter((page) => page.read_status === "read").map((page) => page.id);
}
