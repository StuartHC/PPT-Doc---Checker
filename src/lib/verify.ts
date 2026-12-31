import { parseDate } from "./normalize";
import { acceptChip, acceptDate, sameCell } from "./validate";
import type { Confidence, PageParasite, PagePet, PageRead, PageVaccine } from "./types";

export const DOUBLE_READ_ROLES = new Set(["passport", "cvs", "export_certificate"]);

export function needsDoubleRead(role: string): boolean {
  return DOUBLE_READ_ROLES.has(role);
}

function cellConfidence(values: Confidence[]): Confidence {
  if (values.includes("unreadable")) return "unreadable";
  if (values.includes("low")) return "low";
  if (values.includes("medium")) return "medium";
  return "high";
}

function pickCell(reads: { value: string | null; confidence: Confidence }[]): { value: string | null; confidence: Confidence; readings: string[]; agreed: boolean } {
  const present = reads.filter((read) => read.value);
  const readings = reads.map((read) => read.value ?? "");
  if (present.length === 0) return { value: null, confidence: "unreadable", readings, agreed: true };
  if (present.length === 1 && reads.length > 1) {
    return { value: present[0].value, confidence: "low", readings, agreed: false };
  }
  if (present.every((read) => sameCell(read.value, present[0].value))) {
    const confidence = present.every((read) => read.confidence === "high") ? "high" : "medium";
    return { value: present[0].value, confidence, readings, agreed: true };
  }
  const counts = new Map<string, { value: string; n: number }>();
  for (const read of present) {
    const key = (read.value ?? "").replace(/\s+/g, "").toUpperCase();
    const current = counts.get(key) ?? { value: read.value!, n: 0 };
    current.n += 1;
    counts.set(key, current);
  }
  const winner = [...counts.values()].sort((a, b) => b.n - a.n)[0];
  if (winner && winner.n >= 2) return { value: winner.value, confidence: "medium", readings, agreed: true };
  return { value: present[0]?.value ?? null, confidence: "low", readings, agreed: false };
}

function vaccineKey(row: PageVaccine, index: number): string {
  return `${row.table || "rabies"}:${row.row ?? index + 1}`;
}

function parasiteKey(row: PageParasite, index: number): string {
  return `${row.kind || "unknown"}:${row.date || ""}:${row.row ?? index + 1}`;
}

function matchParasite(rows: PageParasite[], target: PageParasite): PageParasite | null {
  return rows.find((row) => row.kind === target.kind && (row.date || "") === (target.date || "")) ?? null;
}

function vaccineDisease(row: PageVaccine): string {
  const text = (row.disease || row.table || "").toLowerCase();
  if (text.includes("lepto")) return "leptospirosis";
  return text;
}

function vaccineFullness(row: PageVaccine): number {
  return [row.dateGiven, row.validUntil, row.vaccineName, row.manufacturer, row.batch].filter(Boolean).length;
}

function mergeSameDate(rows: PageVaccine[]): PageVaccine[] {
  const out: PageVaccine[] = [];
  const batchKey = (value: string | null | undefined) => (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  for (const row of rows) {
    const existing = out.find((item) => {
      if (vaccineDisease(item) !== vaccineDisease(row)) return false;
      const sameDay = Boolean(item.dateGiven && row.dateGiven && (item.dateGiven === row.dateGiven || (parseDate(item.dateGiven) && parseDate(item.dateGiven) === parseDate(row.dateGiven))));
      const sameBatch = Boolean(batchKey(item.batch) && batchKey(item.batch) === batchKey(row.batch));
      return sameDay || sameBatch;
    });
    if (!existing) {
      const hasConfident = out.some((item) => vaccineDisease(item) === vaccineDisease(row) && (item.batch || item.dateGiven) && item.confidence !== "unreadable" && item.confidence !== "low");
      const unreadExtra = !row.batch && !row.dateGiven;
      if (hasConfident && unreadExtra) continue;
      out.push(row);
      continue;
    }
    const fuller = vaccineFullness(row) > vaccineFullness(existing) ? row : existing;
    const weaker = fuller === row ? existing : row;
    const merged = reconcileVaccine([fuller, weaker]);
    merged.vaccineName = fuller.vaccineName || weaker.vaccineName;
    merged.manufacturer = fuller.manufacturer || weaker.manufacturer;
    merged.batch = fuller.batch || weaker.batch;
    merged.validUntil = fuller.validUntil || weaker.validUntil;
    if (fuller.vaccineName && weaker.vaccineName && fuller.vaccineName !== weaker.vaccineName) {
      merged.readings = { ...(merged.readings ?? {}), vaccineName: [fuller.vaccineName, weaker.vaccineName] };
      merged.confidence = "low";
    }
    out[out.indexOf(existing)] = merged;
  }
  return out;
}

function rowLooksSame(a: PageVaccine, b: PageVaccine): boolean {
  if (a.dateGiven && b.dateGiven && parseDate(a.dateGiven) && parseDate(a.dateGiven) === parseDate(b.dateGiven)) return true;
  if (a.batch && b.batch && sameCell(a.batch, b.batch)) return true;
  return !a.dateGiven && !b.dateGiven && !a.batch && !b.batch;
}

function matchVaccine(rows: PageVaccine[], target: PageVaccine, index: number): PageVaccine | null {
  const key = vaccineKey(target, index);
  const byPosition = rows.find((row, rowIndex) => vaccineKey(row, rowIndex) === key);
  if (byPosition && rowLooksSame(target, byPosition)) return byPosition;
  if (byPosition && (!target.dateGiven || !byPosition.dateGiven || !target.batch || !byPosition.batch)) return byPosition;
  return rows.find((row) => rowLooksSame(target, row) && (target.dateGiven || target.batch)) ?? byPosition ?? null;
}

function reconcileVaccine(rows: PageVaccine[]): PageVaccine {
  const cells = ["dateGiven", "validUntil", "vaccineName", "manufacturer", "batch"] as const;
  const next: PageVaccine = {
    disease: rows.find((row) => row.disease)?.disease ?? null,
    table: rows[0]?.table ?? "rabies",
    row: rows[0]?.row,
    dateGiven: null,
    validUntil: null,
    vaccineName: null,
    manufacturer: null,
    batch: null,
    confidence: "unreadable",
    cells: {},
    readings: {},
  };
  for (const cell of cells) {
    const picked = pickCell(rows.map((row) => ({ value: row[cell], confidence: row.cells?.[cell] ?? row.confidence })));
    const dated = cell === "dateGiven" || cell === "validUntil" ? acceptDate(picked.value) : { value: picked.value, unread: false };
    next[cell] = dated.unread && cell !== "vaccineName" && cell !== "manufacturer" && cell !== "batch" ? null : picked.value;
    if ((cell === "dateGiven" || cell === "validUntil") && picked.value && dated.unread) next[cell] = null;
    next.cells![cell] = dated.unread && (cell === "dateGiven" || cell === "validUntil") && picked.value ? "unreadable" : picked.confidence;
    next.readings![cell] = picked.readings.filter(Boolean);
  }
  next.confidence = cellConfidence(Object.values(next.cells ?? {}));
  return next;
}

function reconcileParasite(rows: PageParasite[]): PageParasite {
  const date = pickCell(rows.map((row) => ({ value: row.date, confidence: row.cells?.date ?? row.confidence })));
  const product = pickCell(rows.map((row) => ({ value: row.product, confidence: row.cells?.product ?? row.confidence })));
  const manufacturer = pickCell(rows.map((row) => ({ value: row.manufacturer, confidence: row.cells?.manufacturer ?? row.confidence })));
  const accepted = acceptDate(date.value);
  return {
    kind: rows.find((row) => row.kind !== "unknown")?.kind ?? "unknown",
    table: rows[0]?.table ?? "parasites",
    row: rows[0]?.row,
    date: date.value && accepted.unread ? null : date.value,
    product: product.value,
    manufacturer: manufacturer.value,
    confidence: cellConfidence([date.confidence, product.confidence, manufacturer.confidence]),
    cells: {
      date: date.value && accepted.unread ? "unreadable" : date.confidence,
      product: product.confidence,
      manufacturer: manufacturer.confidence,
    },
  };
}

function reconcilePet(pets: PagePet[]): PagePet {
  const fields = ["name", "microchip", "species", "breed", "sex", "dateOfBirth", "colour"] as const;
  const pet: PagePet = {
    name: null, microchip: null, species: null, breed: null, sex: null, dateOfBirth: null, colour: null,
    rabies: [], otherVaccines: [], parasites: [],
  };
  for (const field of fields) {
    const picked = pickCell(pets.map((item) => ({ value: item[field], confidence: item[field] ? "high" : "unreadable" })));
    if (field === "microchip") {
      const accepted = acceptChip(picked.value);
      pet.microchip = accepted.unread ? null : accepted.value;
    } else if (field === "dateOfBirth") {
      const accepted = acceptDate(picked.value);
      pet.dateOfBirth = accepted.unread ? null : accepted.value;
    } else {
      pet[field] = picked.value;
    }
    (pet as PagePet & { marks?: Record<string, Confidence> }).marks = {
      ...((pet as PagePet & { marks?: Record<string, Confidence> }).marks ?? {}),
      [field]: picked.agreed ? (picked.confidence === "unreadable" ? "medium" : picked.confidence === "low" ? "medium" : picked.confidence) : "low",
    };
  }
  const rabiesRows = new Map<string, PageVaccine[]>();
  pets.forEach((item) => {
    item.rabies.forEach((row, index) => {
      const matchIndex = item.rabies.findIndex((candidate, candidateIndex) => vaccineKey(candidate, candidateIndex) === vaccineKey(row, index));
      const key = vaccineKey(row, matchIndex >= 0 ? matchIndex : index);
      const list = rabiesRows.get(key) ?? [];
      list.push(row);
      rabiesRows.set(key, list);
    });
  });
  // Rebuild from the first read's row order, then append rows only later reads saw.
  const first = pets[0];
  const used = new Set<string>();
  const reconcileList = (source: "rabies" | "otherVaccines") => {
    const kept: PageVaccine[] = [];
    const seen = new Set<string>();
    const remember = (row: PageVaccine, index: number) => `${vaccineDisease(row)}|${row.dateGiven || ""}|${row.batch || ""}|${index}`;
    first[source].forEach((row, index) => {
      const matched = pets.map((item) => item[source].find((candidate) => vaccineDisease(candidate) === vaccineDisease(row) && ((candidate.dateGiven && candidate.dateGiven === row.dateGiven) || (candidate.batch && candidate.batch === row.batch) || candidate.row === row.row)) ?? null).filter((item): item is PageVaccine => Boolean(item));
      const next = reconcileVaccine(matched.length ? matched : [row]);
      if ((next.vaccineName || "").includes("/")) next.confidence = "low";
      kept.push(next);
      seen.add(remember(row, index));
    });
    pets.slice(1).forEach((item) => {
      item[source].forEach((row, index) => {
        if (kept.some((existing) => vaccineDisease(existing) === vaccineDisease(row) && (existing.dateGiven === row.dateGiven || existing.batch === row.batch))) return;
        const keptRow = reconcileVaccine([row]);
        keptRow.confidence = "low";
        kept.push(keptRow);
        seen.add(remember(row, index));
      });
    });
    return kept;
  };
  pet.rabies = mergeSameDate(reconcileList("rabies"));
  pet.otherVaccines = mergeSameDate(reconcileList("otherVaccines"));
  const keptParasites: PageParasite[] = [];
  first.parasites.forEach((row) => {
    const matched = pets.map((item) => matchParasite(item.parasites, row)).filter((item): item is PageParasite => Boolean(item));
    keptParasites.push(reconcileParasite(matched.length ? matched : [row]));
  });
  pets.slice(1).forEach((item) => {
    item.parasites.forEach((row) => {
      if (keptParasites.some((existing) => existing.kind === row.kind && (existing.date || "") === (row.date || ""))) return;
      const kept = reconcileParasite([row]);
      kept.confidence = "low";
      keptParasites.push(kept);
    });
  });
  pet.parasites = keptParasites;
  void rabiesRows;
  void parasiteKey;
  return pet;
}

export function reconcileFullReads(reads: PageRead[]): PageRead {
  const usable = reads.filter(Boolean);
  const base = structuredClone(usable[0]);
  if (usable.length === 1) return sanitizePage(base);
  const petCount = Math.max(...usable.map((page) => page.pets.length));
  const pets: PagePet[] = [];
  for (let index = 0; index < petCount; index++) {
    const group = usable.map((page) => page.pets[index]).filter((pet): pet is PagePet => Boolean(pet));
    if (group.length) pets.push(reconcilePet(group));
  }
  base.pets = pets;
  for (const pet of pets) {
    const marks = (pet as PagePet & { marks?: Record<string, Confidence> }).marks ?? {};
    for (const [key, value] of Object.entries(marks)) base.fieldConfidence[key] = value;
  }
  const keys = ["certificateNumber", "awbNumber", "departureDate", "arrivalDate", "departureAirport", "destinationAirport", "destinationCountry", "consignee", "consignor", "owner", "permitNumber", "permitValidFrom", "permitValidUntil", "permitPort"] as const;
  for (const key of keys) {
    const picked = pickCell(usable.map((page) => ({ value: page[key], confidence: page.fieldConfidence[key] ?? (page[key] ? "high" : "unreadable") })));
    base[key] = picked.value;
    base.fieldConfidence[key] = picked.confidence;
  }
  base.regions = usable.find((page) => page.regions?.length)?.regions ?? base.regions;
  return sanitizePage(base);
}

export function sanitizePage(page: PageRead): PageRead {
  const next = structuredClone(page);
  for (const pet of next.pets) {
    const chip = acceptChip(pet.microchip);
    pet.microchip = chip.unread ? null : chip.value;
    if (chip.unread) next.fieldConfidence.microchip = "unreadable";
    else if (chip.flagged) next.fieldConfidence.microchip = "low";
    const born = acceptDate(pet.dateOfBirth);
    if (pet.dateOfBirth && born.unread) {
      pet.dateOfBirth = null;
      next.fieldConfidence.dateOfBirth = "unreadable";
    }
    for (const row of [...pet.rabies, ...pet.otherVaccines]) {
      for (const cell of ["dateGiven", "validUntil"] as const) {
        if (row[cell] && acceptDate(row[cell]).unread) {
          row[cell] = null;
          row.cells = { ...(row.cells ?? {}), [cell]: "unreadable" };
        }
      }
    }
    for (const row of pet.parasites) {
      if (row.date && acceptDate(row.date).unread) {
        row.date = null;
        row.cells = { ...(row.cells ?? {}), date: "unreadable" };
      }
    }
  }
  return next;
}

export function readsDisagree(first: PageRead, second: PageRead): boolean {
  const left = sanitizePage(first);
  const right = sanitizePage(second);
  if (left.pets.length !== right.pets.length) return true;
  for (let index = 0; index < left.pets.length; index++) {
    const a = left.pets[index];
    const b = right.pets[index];
    if (!sameCell(a.microchip, b.microchip) || !sameCell(a.dateOfBirth, b.dateOfBirth)) return true;
    if (a.rabies.length !== b.rabies.length) return true;
    for (let row = 0; row < a.rabies.length; row++) {
      const match = matchVaccine(b.rabies, a.rabies[row], row);
      if (!match) return true;
      for (const cell of ["dateGiven", "validUntil", "batch", "vaccineName", "manufacturer"] as const) {
        if (!sameCell(a.rabies[row][cell], match[cell])) return true;
      }
    }
  }
  return false;
}

export function joinHalves(left: PageRead, right: PageRead): PageRead {
  const merged = reconcileFullReads([left]);
  const offsetPets = right.pets.map((pet) => ({
    ...pet,
    rabies: pet.rabies.map((row, index) => ({ ...row, row: (left.pets[0]?.rabies.length ?? 0) + (row.row ?? index + 1) })),
    parasites: pet.parasites.map((row, index) => ({ ...row, row: (left.pets[0]?.parasites.length ?? 0) + (row.row ?? index + 1) })),
  }));
  if (!merged.pets.length) merged.pets = offsetPets;
  else if (offsetPets[0]) {
    const target = merged.pets[0];
    const extra = offsetPets[0];
    for (const key of ["name", "microchip", "species", "breed", "sex", "dateOfBirth", "colour"] as const) {
      if (!target[key] && extra[key]) target[key] = extra[key];
    }
    for (const row of extra.rabies) {
      if (!target.rabies.some((existing) => existing.dateGiven === row.dateGiven && existing.batch === row.batch)) target.rabies.push(row);
    }
    for (const row of extra.otherVaccines) {
      if (!target.otherVaccines.some((existing) => (existing.disease || "") === (row.disease || "") && existing.dateGiven === row.dateGiven)) target.otherVaccines.push(row);
    }
    for (const row of extra.parasites) {
      if (!target.parasites.some((existing) => existing.kind === row.kind && existing.date === row.date)) target.parasites.push(row);
    }
    merged.pets.push(...offsetPets.slice(1));
  }
  for (const key of ["owner", "certificateNumber", "awbNumber"] as const) {
    if (!merged[key] && right[key]) merged[key] = right[key];
  }
  merged.readable = left.readable || right.readable;
  return merged;
}

export function markPageUncertain(page: PageRead): PageRead {
  const next = structuredClone(page);
  for (const key of Object.keys(next.fieldConfidence)) {
    if (next.fieldConfidence[key] === "high") next.fieldConfidence[key] = "medium";
  }
  next.notes = [next.notes, "The reader call limit was reached. These readings are uncertain."].filter(Boolean).join(" ");
  return next;
}
