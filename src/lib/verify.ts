import { cropEnlarge, defaultCriticalBoxes } from "./pages";
import { parseDate } from "./normalize";
import { dateCannotBeRight, reconcileFieldReads, type FieldRead } from "./reconcile";
import type { Confidence, FieldRegion, PageRead } from "./types";
import type { CropFieldRead } from "./reader";

export const VERIFY_ROLES = new Set(["passport", "cvs", "export_certificate"]);

export interface CriticalField {
  name: string;
  value: string | null;
  confidence: Confidence;
  ambiguous: string[];
}

export function needsVerify(role: string): boolean {
  return VERIFY_ROLES.has(role);
}

export function criticalFields(page: PageRead): CriticalField[] {
  const fields: CriticalField[] = [];
  const push = (name: string, value: string | null, confidence: Confidence) => {
    if (!value && confidence === "unreadable") return;
    fields.push({
      name,
      value,
      confidence: value ? confidence : "unreadable",
      ambiguous: page.ambiguous?.[name] ?? [],
    });
  };
  for (const [index, pet] of page.pets.entries()) {
    const conf = (key: string, value: string | null): Confidence => page.fieldConfidence[key] ?? (value ? "high" : "unreadable");
    push(`pets.${index}.microchip`, pet.microchip, conf("microchip", pet.microchip));
    push(`pets.${index}.dateOfBirth`, pet.dateOfBirth, conf("dateOfBirth", pet.dateOfBirth));
    pet.rabies.forEach((row, rabiesIndex) => {
      push(`pets.${index}.rabies.${rabiesIndex}.dateGiven`, row.dateGiven, row.confidence);
      push(`pets.${index}.rabies.${rabiesIndex}.validUntil`, row.validUntil, row.confidence);
      push(`pets.${index}.rabies.${rabiesIndex}.batch`, row.batch, row.confidence);
      push(`pets.${index}.rabies.${rabiesIndex}.vaccineName`, row.vaccineName, row.confidence);
      push(`pets.${index}.rabies.${rabiesIndex}.manufacturer`, row.manufacturer, row.confidence);
    });
    pet.parasites.forEach((row, parasiteIndex) => {
      push(`pets.${index}.parasites.${parasiteIndex}.date`, row.date, row.confidence);
      push(`pets.${index}.parasites.${parasiteIndex}.product`, row.product, row.confidence);
    });
  }
  return fields.filter((field) => field.value);
}

export function boxesFor(page: PageRead): FieldRegion[] {
  if (page.regions?.length) return page.regions;
  return defaultCriticalBoxes();
}

export async function cropsForPage(jpeg: Buffer, page: PageRead): Promise<{ jpeg: Buffer; label: string }[]> {
  const boxes = boxesFor(page);
  const crops = [];
  for (const box of boxes.slice(0, 4)) {
    crops.push({
      jpeg: await cropEnlarge(jpeg, box),
      label: `Crop of the ${box.field} area. Transcribe chip, rabies, parasite and date of birth values visible here.`,
    });
  }
  return crops;
}

export function readsFromCrop(fields: CropFieldRead[], name: string): FieldRead | null {
  const found = fields.find((field) => field.name === name || field.name.endsWith(name.split(".").slice(-1)[0] ?? ""));
  if (!found) return null;
  return { value: found.value, confidence: found.confidence, ambiguous: found.ambiguous };
}

export function applyReconciled(page: PageRead, name: string, reconciled: ReturnType<typeof reconcileFieldReads>): PageRead {
  const next: PageRead = structuredClone(page);
  next.ambiguous = { ...(next.ambiguous ?? {}), [name]: reconciled.ambiguous };
  next.fieldConfidence = { ...next.fieldConfidence, [name.split(".").slice(-1)[0] ?? name]: reconciled.confidence };
  const parts = name.split(".");
  if (parts[0] !== "pets") return next;
  const pet = next.pets[Number(parts[1])];
  if (!pet) return next;
  if (parts[2] === "microchip" || parts[2] === "dateOfBirth") {
    pet[parts[2]] = reconciled.value;
    return next;
  }
  if (parts[2] === "rabies") {
    const row = pet.rabies[Number(parts[3])];
    if (!row) return next;
    const field = parts[4] as "dateGiven" | "validUntil" | "batch" | "vaccineName" | "manufacturer";
    row[field] = reconciled.value;
    row.confidence = reconciled.confidence;
    return next;
  }
  if (parts[2] === "parasites") {
    const row = pet.parasites[Number(parts[3])];
    if (!row) return next;
    if (parts[4] === "date" || parts[4] === "product") row[parts[4]] = reconciled.value;
    row.confidence = reconciled.confidence;
  }
  return next;
}

export function fieldsNeedingThirdRead(page: PageRead, second: CropFieldRead[]): string[] {
  return criticalFields(page)
    .filter((field) => {
      const other = readsFromCrop(second, field.name);
      if (!other) return true;
      return (field.value ?? "").replace(/\s+/g, "").toUpperCase() !== (other.value ?? "").replace(/\s+/g, "").toUpperCase();
    })
    .map((field) => field.name);
}

export function reconcilePage(page: PageRead, second: CropFieldRead[], third?: CropFieldRead[] | null): PageRead {
  let next = page;
  for (const field of criticalFields(page)) {
    const secondRead = readsFromCrop(second, field.name) ?? { value: null, confidence: "unreadable" as const, ambiguous: [] };
    const thirdRead = third ? readsFromCrop(third, field.name) : null;
    const reconciled = reconcileFieldReads(
      { value: field.value, confidence: field.confidence, ambiguous: field.ambiguous },
      secondRead,
      thirdRead,
    );
    next = applyReconciled(next, field.name, reconciled);
  }
  return next;
}

export function impossibleDateFields(page: PageRead): string[] {
  const names: string[] = [];
  for (const field of criticalFields(page)) {
    if (!/dateGiven|dateOfBirth|parasites\.\d+\.date$/.test(field.name)) continue;
    const petIndex = Number(field.name.split(".")[1] ?? 0);
    const born = page.pets[petIndex]?.dateOfBirth ?? null;
    if (dateCannotBeRight({ value: field.value, dateOfBirth: born, issueDate: page.issueDate, parse: parseDate })) {
      names.push(field.name);
    }
  }
  return names;
}

export function markUnread(page: PageRead, names: string[]): PageRead {
  let next = page;
  for (const name of names) {
    next = applyReconciled(next, name, {
      value: null,
      confidence: "unreadable",
      ambiguous: [],
      reads: [],
      agreed: false,
    });
  }
  return next;
}
