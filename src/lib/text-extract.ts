import { yearFromExecution } from "./normalize";
import type { Confidence, PageRead } from "./types";

export function pageFromText(text: string, pageNumber: number, pageId: string, documentId: string, roleHint: string): PageRead | null {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length < 40) return null;
  if (looksLikeAwb(compact) || roleHint === "awb") return readAwb(text, pageNumber, pageId, documentId);
  if (looksLikePermit(compact) || roleHint === "permit") return readPermit(text, pageNumber, pageId, documentId);
  return null;
}

function looksLikeAwb(text: string): boolean {
  return /air waybill/i.test(text) && /\d{3}-\d{8}/.test(text);
}

function looksLikePermit(text: string): boolean {
  return /import permit/i.test(text) && /permit number/i.test(text);
}

function readAwb(text: string, pageNumber: number, pageId: string, documentId: string): PageRead {
  const awb = text.match(/\b(\d{3}-\d{8})\b/)?.[1] ?? null;
  const airports = [...text.matchAll(/\b([A-Z][A-Za-z]+(?:\s+[A-Za-z]+)?)\s*\(([A-Z]{3})\)/g)].map((match) => `${match[1]} (${match[2]})`);
  const dest = airportValue(airportAfter(text, "Airport of Destination"))
    ?? airportValue(airports.length >= 2 ? airports[airports.length - 1] : null)
    ?? airportValue(text.match(/\b(DUBAI\s*\(DXB\)|ABU DHABI\s*\(AUH\))\b/i)?.[1] ?? null);
  const dep = airportValue(airportAfter(text, "Airport of Departure"))
    ?? airportValue(airports.length >= 1 ? airports[0] : null)
    ?? airportValue(text.match(/\b(MADRID\s*\(MAD\)|BARCELONA\s*\(BCN\)|MALAGA\s*\(AGP\))\b/i)?.[1] ?? null);
  const flight = text.match(/\b[A-Z0-9]{2}\s*\d{1,4}\s*\((\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\)/i)?.[1]
    ?? text.match(/Requested Flight\/Date[\s\S]{0,40}?(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)/i)?.[1]
    ?? null;
  const executed = text.match(/Executed on(?:\s*\(date\))?[^\d]{0,20}(\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}|\d{1,2}-[A-Z]{3}-\d{4})/i)?.[1]
    ?? text.match(/\b(\d{1,2}-[A-Z]{3}-\d{4})\b/)?.[1]
    ?? text.match(/\b(\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{4})\b/)?.[1]
    ?? null;
  const worked = flight ? yearFromExecution(flight, executed) : null;
  const departureDate = worked?.value ?? flight;
  const consignee = cleanConsignee(
    sliceBetween(text, "Consignee's Name and Address", "Issuing Carrier")
      ?? sliceBetween(text, "Consignee", "Airport of Departure"),
  );
  return basePage({
    pageNumber,
    pageId,
    documentId,
    docKind: "awb",
    awbNumber: awb,
    departureDate,
    executionDate: executed,
    departureDateWorkedOut: Boolean(worked?.workedOut),
    departureAirport: dep,
    destinationAirport: dest,
    destinationCountry: dest && /dubai|dxb|auh|abu dhabi|united arab/i.test(dest) ? "United Arab Emirates" : null,
    consignee,
    notes: "Read from the air waybill text layer.",
  });
}

function readPermit(text: string, pageNumber: number, pageId: string, documentId: string): PageRead {
  const permitNumber = text.match(/Permit Number\s+([A-Z0-9-]+)/i)?.[1] ?? null;
  const validUntil = text.match(/Valid till\s+(\d{1,2}-\d{1,2}-\d{4})/i)?.[1] ?? null;
  const issued = text.match(/\bDate\s+(\d{1,2}-\d{1,2}-\d{4})/i)?.[1] ?? null;
  const arrival = text.match(/(\d{1,2}-\d{1,2}-\d{4})\s+Expected Date of Arrival/i)?.[1]
    ?? text.match(/Expected Date of Arrival\s+(\d{1,2}-\d{1,2}-\d{4})/i)?.[1]
    ?? null;
  const portRaw = text.match(/([A-Za-z ]+airport)\s+Port of Entry/i)?.[1]?.trim()
    ?? text.match(/Port of Entry\s+([A-Za-z ]+?)(?:\s+Class|\s+Shipping|$)/i)?.[1]?.trim()
    ?? null;
  const port = portRaw && !/class|shipping|permit|date|dogs|cats/i.test(portRaw) ? portRaw : null;
  const chip = text.match(/\b(\d{3}\s+\d{3}\s+\d{3}\s+\d{3}\s+\d{3})\b/)?.[1]
    ?? text.match(/\b(\d{15})\b/)?.[1]
    ?? null;
  const breed = breedAfterChip(text, chip)
    ?? text.match(/Microchip Number[\s\S]{0,80}?([A-Z][A-Za-z]+(?:\s+[A-Za-z]+){0,3})\s+(?:Imported|Dogs|Cats)/i)?.[1]?.trim()
    ?? null;
  const species = /dogs?/i.test(text) ? "dog" : /cats?/i.test(text) ? "cat" : null;
  return basePage({
    pageNumber,
    pageId,
    documentId,
    docKind: "permit",
    permitNumber,
    permitValidFrom: issued,
    permitValidUntil: validUntil,
    arrivalDate: arrival,
    permitPort: port,
    destinationAirport: port,
    destinationCountry: "United Arab Emirates",
    pets: chip || breed ? [{
      name: null,
      microchip: chip,
      species,
      breed,
      sex: null,
      dateOfBirth: null,
      colour: null,
      rabies: [],
      otherVaccines: [],
      parasites: [],
    }] : [],
    notes: "Read from the import permit text layer.",
  });
}

const LABEL = /requested flight|amount of insurance|airport of destination|airport of departure|account number|issuing carrier/i;

export function airportValue(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed || LABEL.test(trimmed)) return null;
  if (/\([A-Z]{3}\)/.test(trimmed) || /\b(DXB|AUH|MAD|BCN|AGP|DOH)\b/.test(trimmed)) return trimmed;
  if (/dubai|abu dhabi|madrid|barcelona|malaga|doha/i.test(trimmed)) return trimmed;
  return null;
}

function airportAfter(text: string, label: string): string | null {
  const from = text.toLowerCase().indexOf(label.toLowerCase());
  if (from < 0) return null;
  const rest = text.slice(from + label.length, from + label.length + 280);
  const named = [...rest.matchAll(/\b([A-Z][A-Za-z]+)\s*\(([A-Z]{3})\)/g)].map((match) => `${match[1]} (${match[2]})`);
  if (/destination/i.test(label) && named.length >= 2) return named[1];
  if (named.length) return named[0];
  const code = rest.match(/\b(DXB|AUH|MAD|BCN|AGP|DOH)\b/);
  return code ? code[1] : null;
}

function cleanConsignee(value: string | null): string | null {
  if (!value) return null;
  const line = value.split(/\n|  {2,}/).map((part) => part.trim()).filter(Boolean)[0] ?? value;
  const cleaned = line.replace(/\s+/g, " ").slice(0, 120);
  if (/account number|it is agreed|subject to the conditions|not negotiable/i.test(cleaned)) return null;
  return cleaned;
}

function breedAfterChip(text: string, chip: string | null): string | null {
  if (!chip) return null;
  const lines = text.split(/\n/).map((line) => line.trim()).filter(Boolean);
  const compact = chip.replace(/\s/g, "");
  const index = lines.findIndex((line) => line.replace(/\s/g, "") === compact);
  if (index < 0) return null;
  for (const line of lines.slice(index + 1, index + 4)) {
    if (/^(imported|dogs?|cats?|name|scientific name|type)$/i.test(line)) continue;
    if (/^[A-Za-z][A-Za-z /-]{2,40}$/.test(line)) return line;
  }
  return null;
}

function sliceBetween(text: string, start: string, end: string): string | null {
  const from = text.toLowerCase().indexOf(start.toLowerCase());
  if (from < 0) return null;
  const rest = text.slice(from + start.length);
  const to = rest.toLowerCase().indexOf(end.toLowerCase());
  return (to >= 0 ? rest.slice(0, to) : rest).trim() || null;
}

function basePage(partial: Partial<PageRead> & Pick<PageRead, "pageNumber" | "pageId" | "documentId" | "docKind">): PageRead {
  const confidence: Record<string, Confidence> = {};
  for (const [key, value] of Object.entries(partial)) {
    if (typeof value === "string" && value) confidence[key] = "high";
  }
  if (partial.pets?.[0]?.microchip) confidence.microchip = "high";
  return {
    readable: true,
    orientation: "upright",
    historical: false,
    certificateNumber: null,
    awbNumber: null,
    departureDate: null,
    arrivalDate: null,
    departureAirport: null,
    destinationAirport: null,
    destinationCountry: null,
    consignee: null,
    consignor: null,
    owner: null,
    permitNumber: null,
    permitValidFrom: null,
    permitValidUntil: null,
    permitPort: null,
    pets: [],
    notes: null,
    fieldConfidence: confidence,
    ...partial,
  };
}
