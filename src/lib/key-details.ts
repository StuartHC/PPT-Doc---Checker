import { digitsOnly, parseDate, sexGroup, staffDate } from "./normalize";
import type { KeyDetails } from "./types";

export const SEX_CHOICES = ["Female", "Male", "Female neutered", "Male neutered"] as const;

export function emptyKeyDetails(): KeyDetails {
  return { microchip: "", rabiesDate: "", rabiesBatch: "", breed: "", dateOfBirth: "", sex: "", neutered: "" };
}

export function readKeyDetails(value: unknown): KeyDetails | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const details: KeyDetails = {
    microchip: text(row.microchip),
    rabiesDate: text(row.rabiesDate),
    rabiesBatch: text(row.rabiesBatch),
    breed: text(row.breed),
    dateOfBirth: text(row.dateOfBirth),
    sex: text(row.sex),
    neutered: text(row.neutered),
  };
  if (details.sex === "Female neutered") {
    details.sex = "Female";
    details.neutered = details.neutered || "yes";
  }
  if (details.sex === "Male neutered") {
    details.sex = "Male";
    details.neutered = details.neutered || "yes";
  }
  details.rabiesDate = staffDate(details.rabiesDate);
  details.dateOfBirth = staffDate(details.dateOfBirth);
  return keyDetailsError(details) ? null : details;
}

export function keyDetailsError(details: KeyDetails): string | null {
  const chip = digitsOnly(details.microchip);
  if (chip.length !== 15) return "Enter the 15-digit microchip.";
  if (!parseDate(staffDate(details.rabiesDate))) return "Enter the rabies vaccination date as dd/mm/yyyy.";
  if (!details.rabiesBatch.trim()) return "Enter the rabies batch.";
  if (!details.breed.trim()) return "Enter the breed.";
  if (!parseDate(staffDate(details.dateOfBirth))) return "Enter the date of birth as dd/mm/yyyy.";
  if (sexGroup(details.sex).group === "unknown") return "Choose the sex.";
  if (details.neutered && details.neutered !== "yes" && details.neutered !== "no") return "Choose yes or no for neutered.";
  return null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
