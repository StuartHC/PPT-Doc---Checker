import { confident, levenshtein, normalizeChip, parseDate, yearFromExecution } from "./normalize";
import { acceptChip, acceptDate } from "./validate";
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
  if (role === "awb") {
    extraction.departureDate = withExecutionYear(extraction.departureDate, pages, documentId, filename);
    extraction.arrivalDate = withExecutionYear(extraction.arrivalDate, pages, documentId, filename);
  }
  return extraction;
}

function withExecutionYear(
  current: Seen,
  pages: PageRead[],
  documentId: string,
  filename: string,
): Seen {
  const execution = pages.map((page) => page.executionDate || page.issueDate).find((value) => parseDate(value));
  const worked = yearFromExecution(current.value, execution ?? null);
  if (!worked) return current;
  return {
    ...current,
    value: worked.value,
    workedOut: worked.workedOut || current.workedOut,
    documentId,
    filename,
    documentRole: "awb",
  };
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

export function distinctChips(pets: { microchip: { value: string | null } }[]): string[] {
  return [...new Set(pets.map((pet) => normalizeChip(pet.microchip.value)).filter((chip): chip is string => Boolean(chip && chip.length >= 8)))];
}

function mergePets(pages: PageRead[], documentId: string, role: DocRole, filename: string): PetFields[] {
  const mappedPets: PetFields[] = [];
  for (const page of pages) {
    if (page.docKind === "anexo_c") continue;
    for (const pet of page.pets) {
      const mapped = mapPet(pet, page, documentId, role, filename);
      if (!hasPetSignal(mapped)) continue;
      mappedPets.push(mapped);
    }
  }
  return mergeAnimalPages(mappedPets, role === "other");
}

function chipsCompatible(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length !== 15 || b.length !== 15) {
    const shorter = a.length < b.length ? a : b;
    const longer = a.length < b.length ? b : a;
    return longer.startsWith(shorter) || longer.endsWith(shorter) || levenshtein(a, b) <= 1;
  }
  return levenshtein(a, b) <= 1;
}

export function mergeAnimalPages(pets: PetFields[], history = false): PetFields[] {
  if (pets.length <= 1) return pets;
  const chips = pets.map((pet) => normalizeChip(pet.microchip.value)).filter((chip): chip is string => Boolean(chip));
  const unique = [...new Set(chips)];
  const hardConflict = unique.some((chip, index) => unique.slice(index + 1).some((other) => chip.length === 15 && other.length === 15 && chip !== other && levenshtein(chip, other) > 1));
  if (hardConflict) return pets;
  if (!history && unique.length > 1) return pets;
  const merged = clonePetFields(pets.find((pet) => normalizeChip(pet.microchip.value)?.length === 15) ?? pets[0]);
  for (const extra of pets) {
    if (extra === merged) continue;
    absorbPet(merged, extra);
  }
  return [merged];
}

function clonePetFields(pet: PetFields): PetFields {
  return {
    ...pet,
    rabies: [...pet.rabies],
    otherVaccines: [...pet.otherVaccines],
    parasites: [...pet.parasites],
  };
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
      ambiguous: page.ambiguous?.[key],
    });
  return {
    name: stamp(pet.name, "name"),
    microchip: stampChip(pet.microchip, page, documentId, role, filename),
    species: stamp(pet.species, "species"),
    breed: stamp(pet.breed, "breed"),
    sex: stamp(pet.sex, "sex"),
    dateOfBirth: stampDate(pet.dateOfBirth, "dateOfBirth", page, documentId, role, filename),
    colour: stamp(pet.colour, "colour"),
    rabies: pet.rabies.map((row) => mapVaccine(row, page, documentId, role, filename)),
    otherVaccines: pet.otherVaccines.map((row) => mapVaccine(row, page, documentId, role, filename)),
    parasites: pet.parasites.map((row) => mapParasite(row, page, documentId, role, filename)),
  };
}

function stampChip(value: string | null, page: PageRead, documentId: string, role: DocRole, filename: string): Seen {
  const accepted = acceptChip(value);
  return seen(accepted.unread ? null : accepted.value, accepted.unread ? "unreadable" : accepted.flagged ? "low" : (page.fieldConfidence.microchip ?? "high"), {
    page: page.pageNumber,
    pageId: page.pageId,
    documentId,
    documentRole: role,
    filename,
    raw: value,
  });
}

function stampDate(value: string | null, key: string, page: PageRead, documentId: string, role: DocRole, filename: string): Seen {
  const accepted = acceptDate(value);
  const marked = page.fieldConfidence[key];
  return seen(accepted.unread ? null : accepted.value, accepted.unread ? "unreadable" : (marked ?? "high"), {
    page: page.pageNumber,
    pageId: page.pageId,
    documentId,
    documentRole: role,
    filename,
    raw: value,
  });
}

function mapVaccine(row: PageVaccine, page: PageRead, documentId: string, role: DocRole, filename: string): VaccineRow {
  const stamp = (value: string | null, cell: "dateGiven" | "validUntil" | "vaccineName" | "manufacturer" | "batch", date = false): Seen => {
    const accepted = date ? acceptDate(value) : { value, unread: !value };
    const confidence = accepted.unread ? "unreadable" : (row.cells?.[cell] ?? row.confidence);
    return seen(accepted.unread && date ? null : value, value || date ? confidence : "unreadable", {
      page: page.pageNumber,
      pageId: page.pageId,
      documentId,
      documentRole: role,
      filename,
      raw: value,
      reads: row.readings?.[cell],
    });
  };
  return {
    disease: row.disease,
    table: row.table ?? "rabies",
    row: row.row,
    dateGiven: stamp(row.dateGiven, "dateGiven", true),
    validUntil: stamp(row.validUntil, "validUntil", true),
    vaccineName: stamp(row.vaccineName, "vaccineName"),
    manufacturer: stamp(row.manufacturer, "manufacturer"),
    batch: (() => {
      const stamped = stamp(row.batch, "batch");
      const reads = row.readings?.batch ?? [];
      stamped.agreed = reads.length >= 2 && reads.every((value) => value.replace(/\s+/g, "").toUpperCase() === reads[0].replace(/\s+/g, "").toUpperCase());
      stamped.reads = reads;
      return stamped;
    })(),
  };
}

function mapParasite(row: PageParasite, page: PageRead, documentId: string, role: DocRole, filename: string): ParasiteRow {
  return {
    kind: row.kind,
    date: (() => {
      const accepted = acceptDate(row.date);
      return seen(accepted.unread ? null : accepted.value, accepted.unread ? "unreadable" : (row.cells?.date ?? row.confidence), {
        page: page.pageNumber, pageId: page.pageId, documentId, documentRole: role, filename, raw: row.date,
      });
    })(),
    product: seen(row.product, row.product ? (row.cells?.product ?? row.confidence) : "unreadable", {
      page: page.pageNumber, pageId: page.pageId, documentId, documentRole: role, filename,
    }),
    manufacturer: seen(row.manufacturer, row.manufacturer ? (row.cells?.manufacturer ?? row.confidence) : "unreadable", {
      page: page.pageNumber, pageId: page.pageId, documentId, documentRole: role, filename,
    }),
  };
}

function absorbPet(target: PetFields, extra: PetFields) {
  for (const key of ["name", "microchip", "species", "breed", "sex", "dateOfBirth", "colour"] as const) {
    target[key] = better(target[key], extra[key]);
  }
  target.rabies.push(...extra.rabies);
  target.otherVaccines.push(...extra.otherVaccines);
  target.parasites = mergeParasites([...target.parasites, ...extra.parasites]);
}

function mergeParasites(rows: ParasiteRow[]): ParasiteRow[] {
  const out: ParasiteRow[] = [];
  for (const row of rows) {
    const date = parseDate(row.date.value) ?? row.date.value ?? "";
    const existing = out.find((item) => item.kind === row.kind && (parseDate(item.date.value) ?? item.date.value ?? "") === date);
    if (!existing) {
      out.push(row);
      continue;
    }
    if (!existing.product.value && row.product.value) existing.product = row.product;
    else if (row.product.value && existing.product.value && row.product.value !== existing.product.value) {
      existing.product = { ...existing.product, reads: [...new Set([...(existing.product.reads ?? [existing.product.value]), row.product.value])] };
    }
  }
  return out;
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
      ambiguous: page.ambiguous?.[String(key)],
      workedOut: key === "departureDate" ? page.departureDateWorkedOut : undefined,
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
