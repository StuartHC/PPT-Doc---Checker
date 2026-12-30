import { confident, parseDate } from "./normalize";
import type {
  Confidence,
  DocExtraction,
  DocRole,
  PageParasite,
  PagePet,
  PageRead,
  PageVaccine,
  ParasiteRow,
  PetFields,
  Seen,
  VaccineRow,
} from "./types";
import { emptySeen, seen } from "./types";

export function extractionFromPages(
  documentId: string,
  role: DocRole,
  filename: string,
  pages: PageRead[],
): DocExtraction {
  const unreadablePages = pages.filter((page) => !page.readable).map((page) => page.pageNumber);
  const historical = pages.some((page) => page.historical) || pages.some((page) => isHistoricalKind(page.docKind));
  const docKind = pages.find((page) => page.docKind && page.docKind !== "unknown")?.docKind ?? role;
  const extraction: DocExtraction = {
    documentId,
    role: role === "export_certificate" && pages.some((page) => page.docKind === "anexo_c") && pages.every((page) => page.docKind === "anexo_c" || !page.readable)
      ? "anexo_c"
      : role,
    filename,
    historical: role === "other" ? true : historical && role !== "passport" && role !== "cvs" && role !== "export_certificate",
    docKind,
    certificateNumber: pick(pages, "certificateNumber", documentId, role, filename),
    awbNumber: pick(pages, "awbNumber", documentId, role, filename),
    departureDate: pick(pages, "departureDate", documentId, role, filename),
    arrivalDate: pick(pages, "arrivalDate", documentId, role, filename),
    departureAirport: pick(pages, "departureAirport", documentId, role, filename),
    destinationAirport: pick(pages, "destinationAirport", documentId, role, filename),
    destinationCountry: pick(pages, "destinationCountry", documentId, role, filename),
    consignee: pick(pages, "consignee", documentId, role, filename),
    consignor: pick(pages, "consignor", documentId, role, filename),
    owner: pick(pages, "owner", documentId, role, filename),
    permitNumber: pick(pages, "permitNumber", documentId, role, filename),
    permitValidFrom: pick(pages, "permitValidFrom", documentId, role, filename),
    permitValidUntil: pick(pages, "permitValidUntil", documentId, role, filename),
    permitPort: pick(pages, "permitPort", documentId, role, filename),
    pets: mergePets(pages, documentId, role, filename),
    unreadablePages,
    notes: pages.map((page) => page.notes).filter((note): note is string => Boolean(note)),
  };

  // Anexo C pages that arrived inside the export certificate upload stay available
  // as their own extraction when the caller splits them. Here we only keep the
  // certificate number from an Anexo page if this document is the Anexo itself.
  if (role === "export_certificate") {
    const certPages = pages.filter((page) => page.docKind !== "anexo_c");
    if (certPages.length) {
      extraction.certificateNumber = pick(certPages, "certificateNumber", documentId, role, filename);
    }
  }
  return extraction;
}

export function anexoFromPages(
  documentId: string,
  filename: string,
  pages: PageRead[],
): DocExtraction | null {
  const anexoPages = pages.filter((page) => page.docKind === "anexo_c" || /anexo\s*c/i.test(page.notes ?? ""));
  if (!anexoPages.length) return null;
  return extractionFromPages(documentId, "anexo_c", filename, anexoPages);
}

function mergePets(pages: PageRead[], documentId: string, role: DocRole, filename: string): PetFields[] {
  const pets: PetFields[] = [];
  for (const page of pages) {
    if (page.docKind === "anexo_c") continue;
    for (const pet of page.pets) {
      const mapped = mapPet(pet, page, documentId, role, filename);
      if (!hasPetSignal(mapped)) continue;
      const chip = mapped.microchip.value?.replace(/\D/g, "") ?? "";
      const existing = chip
        ? pets.find((item) => (item.microchip.value ?? "").replace(/\D/g, "") === chip)
        : pets.length === 1 && page.pets.length === 1
          ? pets[0]
          : undefined;
      if (!existing) pets.push(mapped);
      else absorbPet(existing, mapped);
    }
  }
  return pets;
}

function mapPet(pet: PagePet, page: PageRead, documentId: string, role: DocRole, filename: string): PetFields {
  const conf = (key: string, value: string | null): Confidence => {
    const marked = page.fieldConfidence[key];
    if (marked) return marked;
    if (!value) return "unreadable";
    return page.readable ? "high" : "low";
  };
  const stamp = (value: string | null, key: string): Seen =>
    seen(value, conf(key, value), {
      page: page.pageNumber,
      pageId: page.pageId,
      documentId,
      documentRole: role,
      filename,
    });
  return {
    name: stamp(pet.name, "name"),
    microchip: stamp(pet.microchip, "microchip"),
    species: stamp(pet.species, "species"),
    breed: stamp(pet.breed, "breed"),
    sex: stamp(pet.sex, "sex"),
    dateOfBirth: stamp(pet.dateOfBirth, "dateOfBirth"),
    colour: stamp(pet.colour, "colour"),
    rabies: pet.rabies.map((row) => mapVaccine(row, page, documentId, role, filename)),
    otherVaccines: pet.otherVaccines.map((row) => mapVaccine(row, page, documentId, role, filename)),
    parasites: pet.parasites.map((row) => mapParasite(row, page, documentId, role, filename)),
  };
}

function mapVaccine(row: PageVaccine, page: PageRead, documentId: string, role: DocRole, filename: string): VaccineRow {
  const stamp = (value: string | null): Seen =>
    seen(value, value ? row.confidence : "unreadable", {
      page: page.pageNumber,
      pageId: page.pageId,
      documentId,
      documentRole: role,
      filename,
    });
  return {
    disease: row.disease,
    dateGiven: stamp(row.dateGiven),
    validUntil: stamp(row.validUntil),
    vaccineName: stamp(row.vaccineName),
    manufacturer: stamp(row.manufacturer),
    batch: stamp(row.batch),
  };
}

function mapParasite(row: PageParasite, page: PageRead, documentId: string, role: DocRole, filename: string): ParasiteRow {
  const stamp = (value: string | null): Seen =>
    seen(value, value ? row.confidence : "unreadable", {
      page: page.pageNumber,
      pageId: page.pageId,
      documentId,
      documentRole: role,
      filename,
    });
  return {
    kind: row.kind,
    date: stamp(row.date),
    product: stamp(row.product),
    manufacturer: stamp(row.manufacturer),
  };
}

function absorbPet(target: PetFields, extra: PetFields) {
  for (const key of ["name", "microchip", "species", "breed", "sex", "dateOfBirth", "colour"] as const) {
    target[key] = better(target[key], extra[key]);
  }
  target.rabies.push(...extra.rabies);
  target.otherVaccines.push(...extra.otherVaccines);
  target.parasites.push(...extra.parasites);
  target.rabies.sort((a, b) => (parseDate(b.dateGiven.value) ?? "").localeCompare(parseDate(a.dateGiven.value) ?? ""));
}

function better(a: Seen, b: Seen): Seen {
  const rank = { high: 3, medium: 2, low: 1, unreadable: 0 };
  if (!a.value) return b;
  if (!b.value) return a;
  return rank[b.confidence] > rank[a.confidence] ? b : a;
}

function hasPetSignal(pet: PetFields): boolean {
  return Boolean(pet.microchip.value || pet.name.value || pet.breed.value || pet.rabies.length || pet.species.value);
}

function pick(
  pages: PageRead[],
  key: keyof PageRead,
  documentId: string,
  role: DocRole,
  filename: string,
): Seen {
  let best: Seen = emptySeen();
  const rank = { high: 3, medium: 2, low: 1, unreadable: 0 };
  for (const page of pages) {
    const value = page[key];
    if (typeof value !== "string" || !value.trim()) continue;
    const confidence = page.fieldConfidence[String(key)] ?? (page.readable ? "high" : "low");
    const candidate = seen(value, confidence, {
      page: page.pageNumber,
      pageId: page.pageId,
      documentId,
      documentRole: role,
      filename,
    });
    if (!best.value || rank[candidate.confidence] > rank[best.confidence]) best = candidate;
  }
  return best;
}

function isHistoricalKind(kind: string): boolean {
  return /uk_|previous|history|old_certificate|animal_health_certificate/.test(kind);
}

export function applyCorrections(extraction: DocExtraction, corrections: { field_path: string; value: string }[]): DocExtraction {
  const next = structuredClone(extraction);
  for (const correction of corrections) {
    setPath(next, correction.field_path, correction.value);
  }
  return next;
}

function setPath(extraction: DocExtraction, path: string, value: string) {
  const parts = path.split(".");
  if (parts[0] === "pets" && parts.length >= 3) {
    const index = Number(parts[1]);
    const pet = extraction.pets[index];
    if (!pet) return;
    if (parts[2] === "rabies" && parts.length >= 5) {
      const row = pet.rabies[Number(parts[3])];
      if (!row) return;
      const field = parts[4] as keyof VaccineRow;
      if (field !== "disease" && row[field] && typeof row[field] === "object") {
        (row[field] as Seen).value = value;
        (row[field] as Seen).confidence = "high";
      }
      return;
    }
    const field = parts[2] as keyof PetFields;
    const current = pet[field];
    if (current && typeof current === "object" && "confidence" in current) {
      (current as Seen).value = value;
      (current as Seen).confidence = "high";
    }
    return;
  }
  const current = extraction[parts[0] as keyof DocExtraction];
  if (current && typeof current === "object" && "confidence" in current) {
    (current as Seen).value = value;
    (current as Seen).confidence = "high";
  }
}

export function extractionReady(extraction: DocExtraction): boolean {
  return extraction.pets.some((pet) => confident(pet.microchip.confidence) || confident(pet.name.confidence))
    || confident(extraction.awbNumber.confidence)
    || confident(extraction.certificateNumber.confidence)
    || confident(extraction.permitNumber.confidence);
}
