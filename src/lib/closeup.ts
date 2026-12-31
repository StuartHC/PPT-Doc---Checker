import type { FieldRegion, PageRead } from "./types";

export function displayTurn(readRotation: number | null | undefined, read: PageRead | null | undefined): 0 | 90 | 180 | 270 {
  if (readRotation === 90 || readRotation === 180 || readRotation === 270) return readRotation;
  const reported = read?.rotateNeeded;
  if (reported === 90 || reported === 180 || reported === 270) return reported;
  return 0;
}

export function pickCloseupRegion(regions: FieldRegion[] | undefined, field: string, date?: string | null, role?: string | null): FieldRegion | null {
  if (!regions?.length) return null;
  const needle = field.toLowerCase().trim();
  const dated = date ? matchingDateRegions(regions, needle, date) : [];
  if (dated.length) return unionRegions(dated, needle, role);
  const exact = regions.find((item) => item.field.toLowerCase().trim() === needle);
  if (needle.includes("valid until") || needle.includes("valid-until")) {
    const dateBox = regions.find((item) => item.field.toLowerCase().trim() === "rabies date");
    const untilBox = usable(exact) ? exact : regions.find((item) => item.field.toLowerCase().trim() === "rabies valid until");
    if (usable(dateBox) && usable(untilBox) && Math.abs(dateBox!.y - untilBox!.y) < 0.08) {
      return unionRegions([dateBox!, untilBox!], needle, role);
    }
    if (usable(dateBox) && !date) {
      return rowCrop(dateBox!, role);
    }
    if (usable(untilBox) && !date) return untilBox!;
    return null;
  }
  if (usable(exact)) return exact!;
  const kind = needle.includes("internal") ? "internal" : needle.includes("external") ? "external" : "";
  const specific = regions.find((item) => {
    const name = item.field.toLowerCase();
    if (kind && !name.includes(kind)) return false;
    return name === needle || needle.includes(name) || name.includes(needle);
  });
  if (usable(specific)) return specific!;
  if (kind) {
    const line = regions.find((item) => item.field.toLowerCase().includes(kind) && item.field.toLowerCase().includes("parasite"));
    return usable(line) ? line! : null;
  }
  if (needle.includes("microchip")) return null;
  const loose = regions.find((item) => {
    const name = item.field.toLowerCase();
    return name.includes(needle.split(" ").slice(-1)[0] ?? needle);
  });
  return usable(loose) ? loose! : null;
}

function matchingDateRegions(regions: FieldRegion[], needle: string, date: string): FieldRegion[] {
  const key = dateKey(date);
  if (!key) return [];
  const hits = regions.filter((item) => dateKey(item.field) === key || item.field.toLowerCase().includes(date.toLowerCase()));
  if (needle.includes("valid")) {
    const row = hits.filter((item) => /rabies date|rabies valid|rabies row/.test(item.field.toLowerCase()));
    return row.length ? row : hits;
  }
  return hits.filter((item) => item.field.toLowerCase().includes(needle) || item.field.toLowerCase().includes("rabies date"));
}

function unionRegions(regions: FieldRegion[], needle: string, role?: string | null): FieldRegion {
  const x = Math.min(...regions.map((item) => item.x));
  const y = Math.min(...regions.map((item) => item.y));
  const right = Math.max(...regions.map((item) => item.x + item.w));
  const bottom = Math.max(...regions.map((item) => item.y + item.h));
  const box = { field: needle, x, y, w: right - x, h: bottom - y };
  return needle.includes("valid") ? rowCrop(box, role) : box;
}

function rowCrop(box: FieldRegion, role?: string | null): FieldRegion {
  const header = 0.035;
  const y = Math.max(0, box.y - header);
  if (role === "export_certificate") {
    return { field: "rabies valid until", x: Math.max(0, box.x - 0.02), y, w: Math.min(1 - Math.max(0, box.x - 0.02), box.w + 0.04), h: Math.min(0.18, box.h + header + 0.03) };
  }
  return { field: "rabies valid until", x: Math.max(0, box.x - 0.03), y, w: Math.min(1 - Math.max(0, box.x - 0.03), Math.max(box.w + 0.06, 0.62)), h: Math.min(0.2, box.h + header + 0.04) };
}

export function dateKey(value: string): string | null {
  const iso = value.match(/(20\d{2}|19\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) return `${iso[3].padStart(2, "0")}/${iso[2].padStart(2, "0")}/${iso[1]}`;
  const dmy = value.match(/(\d{1,2})[-/. ](\d{1,2}|[A-Za-z]{3,})[-/. ](20\d{2}|19\d{2}|\d{2})/);
  if (!dmy) return null;
  const month = monthNumber(dmy[2]);
  if (!month) return null;
  const year = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
  return `${dmy[1].padStart(2, "0")}/${month}/${year}`;
}

function monthNumber(value: string): string | null {
  if (/^\d{1,2}$/.test(value)) return value.padStart(2, "0");
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const index = months.findIndex((month) => value.toLowerCase().startsWith(month));
  return index >= 0 ? String(index + 1).padStart(2, "0") : null;
}

function usable(region: FieldRegion | undefined | null): boolean {
  return Boolean(region && region.w > 0.02 && region.h > 0.015);
}

export async function locateRabiesRow(jpeg: Buffer, date: string, role?: string | null): Promise<FieldRegion | null> {
  const wanted = dateKey(date);
  if (!wanted) return null;
  const { createWorker } = await import("tesseract.js");
  const sharp = (await import("sharp")).default;
  const meta = await sharp(jpeg).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (!width || !height) return null;
  const worker = await createWorker("eng", 1, { cachePath: "/tmp/tesseract-cache" });
  try {
    const { data } = await worker.recognize(jpeg, {}, { blocks: true, text: true });
    const words = blockWords(data).map((word) => ({
      text: word.text,
      x: word.bbox.x0 / width,
      y: word.bbox.y0 / height,
      w: (word.bbox.x1 - word.bbox.x0) / width,
      h: (word.bbox.y1 - word.bbox.y0) / height,
    }));
    const lines = groupLines(words);
    const hit = lines.find((line) => dateKey(line.map((word) => word.text).join(" ")) === wanted || line.some((word) => dateKey(word.text) === wanted));
    if (!hit) return null;
    const rowY = Math.min(...hit.map((word) => word.y));
    const rowBottom = Math.max(...hit.map((word) => word.y + word.h));
    const sameRow = words.filter((word) => word.y < rowBottom + 0.01 && word.y + word.h > rowY - 0.01);
    const dates = sameRow.filter((word) => dateKey(word.text) || dateKey(sameRow.filter((other) => Math.abs(other.y - word.y) < 0.02).map((other) => other.text).join(" ")));
    const boxes = (dates.length ? dates : hit).map((word) => ({ field: "rabies date", x: word.x, y: word.y, w: word.w, h: word.h }));
    return unionRegions(boxes, "rabies valid until", role);
  } finally {
    await worker.terminate().catch(() => undefined);
  }
}

function blockWords(data: unknown): { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }[] {
  const blocks = (data as { blocks?: { paragraphs?: { lines?: { words?: { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }[] }[] }[] }[] }).blocks ?? [];
  return blocks.flatMap((block) => (block.paragraphs ?? []).flatMap((paragraph) => (paragraph.lines ?? []).flatMap((line) => line.words ?? [])));
}

function groupLines(words: { text: string; x: number; y: number; w: number; h: number }[]) {
  const sorted = [...words].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: typeof sorted[] = [];
  for (const word of sorted) {
    const line = lines.find((item) => Math.abs(item[0].y - word.y) < 0.02);
    if (line) line.push(word);
    else lines.push([word]);
  }
  return lines;
}
