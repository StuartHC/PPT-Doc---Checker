import { currentRabies } from "./compare";
import { formatDayMonthYear, normalizeChip, sexGroup } from "./normalize";
import type { Confidence, DocExtraction, KeyDetails, Seen } from "./types";

export const CRITICAL_FIELDS = ["microchip", "breed", "sex", "dateOfBirth", "rabiesDate", "rabiesBatch"] as const;

export interface MasterField {
  value: string | null;
  confidence: Confidence;
  source: "passport" | "typed" | "confirmed";
  page?: number;
  pageId?: string;
}

export interface MasterRecord {
  confirmed: boolean;
  fields: Record<string, MasterField>;
  uncertain: string[];
}

const FIELD_KEYS = [
  "petName", "species", "breed", "sex", "dateOfBirth", "colour", "microchip",
  "passportNumber", "owner", "rabiesDate", "rabiesManufacturer", "rabiesVaccine",
  "rabiesBatch", "rabiesValidUntil",
] as const;

export function buildMasterRecord(passport: DocExtraction | null, typed: KeyDetails | null, confirmed = false): MasterRecord {
  const pet = passport?.pets[0];
  const rabies = pet ? currentRabies([pet]).row : null;
  const fields: Record<string, MasterField> = {};
  const put = (key: string, seen: Seen | undefined) => {
    fields[key] = {
      value: seen?.value ?? null,
      confidence: seen?.value ? seen.confidence : "unreadable",
      source: "passport",
      page: seen?.page,
      pageId: seen?.pageId,
    };
  };
  put("petName", pet?.name);
  put("species", pet?.species);
  put("breed", pet?.breed);
  put("sex", pet?.sex);
  put("dateOfBirth", pet?.dateOfBirth);
  put("colour", pet?.colour);
  put("microchip", pet?.microchip);
  put("owner", passport?.owner);
  put("rabiesDate", rabies?.dateGiven);
  put("rabiesManufacturer", rabies?.manufacturer);
  put("rabiesVaccine", rabies?.vaccineName);
  put("rabiesBatch", rabies?.batch);
  put("rabiesValidUntil", rabies?.validUntil);
  fields.passportNumber = { value: null, confidence: "unreadable", source: "passport" };

  if (typed) {
    override(fields, "microchip", typed.microchip);
    override(fields, "breed", typed.breed);
    override(fields, "sex", typed.sex);
    override(fields, "dateOfBirth", formatDayMonthYear(typed.dateOfBirth) || typed.dateOfBirth);
    override(fields, "rabiesDate", formatDayMonthYear(typed.rabiesDate) || typed.rabiesDate);
    override(fields, "rabiesBatch", typed.rabiesBatch);
  }

  const uncertain = CRITICAL_FIELDS.filter((key) => {
    const field = fields[key];
    if (!field?.value) return true;
    if (field.source === "typed" || field.source === "confirmed") return false;
    if (field.confidence === "low" || field.confidence === "unreadable") return true;
    if (key === "microchip" && (normalizeChip(field.value)?.length ?? 0) !== 15) return true;
    if (key === "sex" && sexGroup(field.value).group === "unknown") return true;
    return false;
  });

  return { confirmed: confirmed && uncertain.length === 0, fields, uncertain: [...uncertain] };
}

export function masterAsKeyDetails(record: MasterRecord | null): KeyDetails | null {
  if (!record) return null;
  const value = (key: string) => record.fields[key]?.value?.trim() ?? "";
  const details: KeyDetails = {
    microchip: value("microchip"),
    rabiesDate: value("rabiesDate"),
    rabiesBatch: value("rabiesBatch"),
    breed: value("breed"),
    dateOfBirth: value("dateOfBirth"),
    sex: value("sex"),
    neutered: "",
  };
  if (!details.microchip || !details.breed || !details.sex || !details.dateOfBirth || !details.rabiesDate || !details.rabiesBatch) return null;
  return details;
}

export function chipDigitDiff(left: string | null | undefined, right: string | null | undefined): number[] {
  const a = normalizeChip(left) ?? "";
  const b = normalizeChip(right) ?? "";
  const length = Math.max(a.length, b.length);
  const diffs: number[] = [];
  for (let index = 0; index < length; index++) {
    if (a[index] !== b[index]) diffs.push(index + 1);
  }
  return diffs;
}

function override(fields: Record<string, MasterField>, key: string, value: string) {
  if (!value.trim()) return;
  fields[key] = { value: value.trim(), confidence: "high", source: "typed" };
}

export function masterFieldList(): readonly string[] {
  return FIELD_KEYS;
}
