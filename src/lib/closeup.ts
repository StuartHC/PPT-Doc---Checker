import type { FieldRegion, PageRead } from "./types";

export function displayTurn(readRotation: number | null | undefined, read: PageRead | null | undefined): 0 | 90 | 180 | 270 {
  if (readRotation === 90 || readRotation === 180 || readRotation === 270) return readRotation;
  const reported = read?.rotateNeeded;
  if (reported === 90 || reported === 180 || reported === 270) return reported;
  return 0;
}

export function pickCloseupRegion(regions: FieldRegion[] | undefined, field: string, date?: string | null): FieldRegion | null {
  if (!regions?.length) return null;
  const needle = field.toLowerCase().trim();
  const dated = date ? regions.find((item) => item.field.toLowerCase().includes(date.toLowerCase()) && item.field.toLowerCase().includes(needle.includes("valid") ? "valid" : "date")) : undefined;
  if (usable(dated)) return dated!;
  const exact = regions.find((item) => item.field.toLowerCase().trim() === needle);
  if (usable(exact) && !needle.includes("valid")) return exact!;
  if (needle.includes("valid until") || needle.includes("valid-until")) {
    const rowBox = (date ? regions.find((item) => item.field.toLowerCase().includes(date.toLowerCase())) : undefined)
      ?? regions.find((item) => /rabies date|rabies row|rabies$/.test(item.field.toLowerCase()));
    if (usable(rowBox)) return { field: "rabies valid until", x: Math.max(0, rowBox!.x - 0.02), y: Math.max(0, rowBox!.y - 0.03), w: Math.min(1 - Math.max(0, rowBox!.x - 0.02), Math.max(rowBox!.w, 0.55)), h: Math.min(0.16, rowBox!.h + 0.06) };
  }
  if (usable(exact)) return exact!;
  const kind = needle.includes("internal") ? "internal" : needle.includes("external") ? "external" : "";
  const specific = regions.find((item) => {
    const name = item.field.toLowerCase();
    if (kind && !name.includes(kind)) return false;
    return name === needle || needle.includes(name) || name.includes(needle);
  });
  if (usable(specific)) return specific!;
  if (kind) return null;
  const loose = regions.find((item) => {
    const name = item.field.toLowerCase();
    return name.includes(needle.split(" ").slice(-1)[0] ?? needle);
  });
  return usable(loose) ? loose! : null;
}

function usable(region: FieldRegion | undefined): boolean {
  return Boolean(region && region.w > 0.02 && region.h > 0.015);
}
