const MONTHS: Record<string, number> = {
  jan: 1, january: 1, enero: 1, ene: 1,
  feb: 2, february: 2, febrero: 2,
  mar: 3, march: 3, marzo: 3,
  apr: 4, april: 4, abril: 4, abr: 4,
  may: 5, mayo: 5,
  jun: 6, june: 6, junio: 6,
  jul: 7, july: 7, julio: 7,
  aug: 8, august: 8, agosto: 8, ago: 8,
  sep: 9, sept: 9, september: 9, septiembre: 9, set: 9,
  oct: 10, october: 10, octubre: 10,
  nov: 11, november: 11, noviembre: 11,
  dec: 12, december: 12, diciembre: 12, dic: 12,
};

export function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

export function normalizeChip(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = digitsOnly(value);
  return digits.length ? digits : null;
}

export function normalizeAwb(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = digitsOnly(value);
  return digits.length >= 8 ? digits : null;
}

export function normalizeBatch(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return cleaned || null;
}

export function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function parseDayMonth(value: string | null | undefined): { day: number; month: number } | null {
  if (!value) return null;
  const text = value.trim();
  const dmy = text.match(/^(\d{1,2})[\/.\-](\d{1,2})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return { day, month };
  }
  const named = text.match(/^(\d{1,2})[\/.\-\s]*([A-Za-z]{3,12})$/);
  if (named) {
    const month = MONTHS[named[2].toLowerCase()];
    const day = Number(named[1]);
    if (month && day >= 1 && day <= 31) return { day, month };
  }
  return null;
}

export function yearFromExecution(
  flight: string | null | undefined,
  execution: string | null | undefined,
): { value: string; workedOut: boolean } | null {
  if (!flight?.trim()) return null;
  const already = parseDate(flight);
  if (already) return { value: flight.trim(), workedOut: false };
  const parts = parseDayMonth(flight);
  const executed = parseDate(execution);
  if (!parts || !executed) return null;
  const execYear = Number(executed.slice(0, 4));
  const execMonth = Number(executed.slice(5, 7));
  let year = execYear;
  if (parts.month < execMonth && execMonth - parts.month >= 6) year += 1;
  if (parts.month === 1 && execMonth === 12) year = execYear + 1;
  const iso = validYmd(year, parts.month, parts.day);
  if (!iso) return null;
  return {
    value: `${String(parts.day).padStart(2, "0")}/${String(parts.month).padStart(2, "0")}/${year}`,
    workedOut: true,
  };
}

export function parseDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value.trim();
  if (!text) return null;

  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return validYmd(+iso[1], +iso[2], +iso[3]);

  const dmy = text.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/);
  if (dmy) {
    const year = dmy[3].length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3]);
    return validYmd(year, Number(dmy[2]), Number(dmy[1]));
  }

  const named = text.match(/^(\d{1,2})[\/.\-\s]*([A-Za-z]{3,12})[\/.\-\s]*(\d{2,4})$/);
  if (named) {
    const month = MONTHS[named[2].toLowerCase()];
    if (!month) return null;
    const year = named[3].length === 2 ? 2000 + Number(named[3]) : Number(named[3]);
    return validYmd(year, month, Number(named[1]));
  }

  const namedFirst = text.match(/^([A-Za-z]{3,12})\s+(\d{1,2}),?\s+(\d{4})$/);
  if (namedFirst) {
    const month = MONTHS[namedFirst[1].toLowerCase()];
    if (!month) return null;
    return validYmd(Number(namedFirst[3]), month, Number(namedFirst[2]));
  }

  return null;
}

function validYmd(year: number, month: number, day: number): string | null {
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

export function compareIso(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export type SexGroup = "male" | "female" | "unknown";

export function sexGroup(value: string | null | undefined): { group: SexGroup; neutered: boolean | null } {
  if (!value) return { group: "unknown", neutered: null };
  const text = fold(value);
  const neutered = neuteredStatus(value);
  if (/\b(female|hembra|f)\b/.test(text) || text === "fn" || text === "fs") {
    return { group: "female", neutered };
  }
  if (/\b(male|macho|m)\b/.test(text) || text === "mn" || text === "mc") {
    return { group: "male", neutered };
  }
  return { group: "unknown", neutered };
}

export function neuteredStatus(value: string | null | undefined): boolean | null {
  if (!value) return null;
  const text = fold(value);
  if (/\b(not neutered|not castrated|entire|intact|entero|entera|sin castrar)\b/.test(text)) return false;
  if (/\b(neutered|castrat\w*|spayed|esteril\w*|mn|fn|mc|fs)\b/.test(text)) return true;
  return null;
}

export function staffDate(value: string | null | undefined): string {
  const text = value?.trim() ?? "";
  const digits = text.replace(/\D/g, "");
  if (/^\d{8}$/.test(digits) && !/[\/.\-]/.test(text)) {
    return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
  }
  return formatDayMonthYear(text) || text;
}

export function formatDayMonthYear(value: string | null | undefined): string {
  const iso = parseDate(value);
  if (!iso) return value?.trim() ?? "";
  const [year, month, day] = iso.split("-");
  return `${day}/${month}/${year}`;
}

export function speciesGroup(value: string | null | undefined): "dog" | "cat" | "other" | "unknown" {
  if (!value) return "unknown";
  const text = fold(value);
  if (/\b(dog|dogs|canine|canina|canino|canis|perro|perra)\b/.test(text)) return "dog";
  if (/\b(cat|cats|feline|felina|felino|felis|gato|gata)\b/.test(text)) return "cat";
  if (!text) return "unknown";
  return "other";
}

export function airportCode(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = fold(value);
  if (/\bmad\b/.test(text) || text.includes("madrid") || text.includes("barajas")) return "MAD";
  if (/\bdxb\b/.test(text) || text.includes("dubai")) return "DXB";
  if (/\bauh\b/.test(text) || text.includes("abu dhabi")) return "AUH";
  if (/\bdoh\b/.test(text) || text.includes("doha")) return "DOH";
  if (/\bbcn\b/.test(text) || text.includes("barcelona")) return "BCN";
  if (/\bagp\b/.test(text) || text.includes("malaga")) return "AGP";
  const code = value.toUpperCase().match(/\b[A-Z]{3}\b/);
  return code ? code[0] : text || null;
}

export function countryCode(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = fold(value);
  if (text.includes("united arab") || text.includes("uae") || text === "ae" || text.includes("emirates") || text.includes("dubai")) {
    return "AE";
  }
  if (text.includes("spain") || text.includes("espana") || text === "es") return "ES";
  if (text.includes("united kingdom") || text === "uk" || text === "gb" || text.includes("great britain")) return "GB";
  return text || null;
}

const ADDRESS_WORDS = new Set([
  "street", "st", "road", "rd", "avenue", "ave", "calle", "avenida", "plaza", "piso",
  "box", "pobox", "po", "dubai", "madrid", "spain", "espana", "uae", "emirates",
  "united", "arab", "apartment", "apt", "floor", "building", "urb", "urbanizacion",
]);

function countryOnly(value: string): boolean {
  const text = fold(value).replace(/\bthe\b/g, " ").replace(/\s+/g, " ").trim();
  return /^(united arab emirates|uae|emirates|spain|espana|united kingdom|uk|great britain)$/.test(text);
}

export function ownerNames(value: string): string[] {
  return value.split(/\s*[\/|]\s*|\n/).map((part) => ownerNameOnly(part)).filter((part) => part && !countryOnly(part));
}

export function ownerNameOnly(value: string): string {
  const first = value.split(/\n|,|;/)[0] ?? value;
  const withoutCare = first
    .replace(/\bc\/o\b.*$/i, "")
    .replace(/\bcare of\b.*$/i, "")
    .replace(/\batti?n:?\b.*$/i, "");
  return withoutCare.replace(/\s+/g, " ").trim();
}

export function nameTokens(value: string): string[] {
  return fold(ownerNameOnly(value))
    .split(" ")
    .filter((token) => token.length > 1 && !["c", "o", "co", "llc", "sl", "the", "and", "y"].includes(token) && !ADDRESS_WORDS.has(token) && !/^\d+$/.test(token));
}

export function namesClearlyDiffer(a: string, b: string): boolean {
  const left = nameTokens(a);
  const right = nameTokens(b);
  if (!left.length || !right.length) return fold(ownerNameOnly(a)) !== fold(ownerNameOnly(b));
  if (left.join(" ") === right.join(" ")) return false;
  const rightSet = new Set(right);
  const shared = left.filter((token) => rightSet.has(token) && token.length >= 3);
  return shared.length === 0;
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const grid = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = 0; i < rows; i++) grid[i][0] = i;
  for (let j = 0; j < cols; j++) grid[0][j] = j;
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      grid[i][j] = Math.min(grid[i - 1][j] + 1, grid[i][j - 1] + 1, grid[i - 1][j - 1] + cost);
    }
  }
  return grid[a.length][b.length];
}

export function sameDate(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = parseDate(a);
  const right = parseDate(b);
  return Boolean(left && right && left === right);
}

export function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const clean = (value: string) => fold(value.replace(/[®™©]/g, ""));
  return clean(a) === clean(b);
}

function looksLikeDateText(text: string): boolean {
  if (parseDate(text)) return true;
  return /^(0?[1-9]|1[0-2])[\/.\-](\d{2}|\d{4})$/.test(text) || /^([A-Za-z]{3,12})[\/.\-\s]+(\d{2}|\d{4})$/.test(text);
}

export function batchLooksLikeDate(value: string | null | undefined): boolean {
  if (!value) return false;
  const text = value.trim();
  if (looksLikeDateText(text)) return true;
  const asSeparator = text.replace(/[LlI|]/g, "/").replace(/\/+/g, "/");
  const asDigits = text.replace(/[LlI|]/g, "1").replace(/[Oo]/g, "0");
  const mixed = text.replace(/[LlI|]/g, "/").replace(/[Oo]/g, "0").replace(/\/+/g, "/");
  return looksLikeDateText(asSeparator) || looksLikeDateText(asDigits) || looksLikeDateText(mixed);
}

export function parasiteProductKey(value: string): { brand: string; strength: string } {
  const withoutNotes = value
    .split(";")[0]
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:mg|mcg|g|ml|kg|%)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const strength = [...value.replace(/,/g, ".").matchAll(/(\d+(?:\.\d+)?)\s*(?:\/|-)\s*(\d+(?:\.\d+)?)/g)]
    .map((match) => `${match[1]}/${match[2]}`)
    .join("|")
    || [...value.replace(/,/g, ".").matchAll(/(\d+(?:\.\d+)?)/g)].map((match) => match[1]).join("|");
  const brand = fold(withoutNotes).replace(/[^a-z]/g, "");
  return { brand, strength };
}

export function similarText(a: string, b: string): boolean {
  const left = fold(a);
  const right = fold(b);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.includes(right) || right.includes(left)) return true;
  const distance = levenshtein(left.replace(/ /g, ""), right.replace(/ /g, ""));
  const limit = Math.max(left.length, right.length) >= 8 ? 2 : 1;
  return distance <= limit;
}

const CROSS_WORDS = new Set([
  "mestizo", "mestiza", "mestizos", "mestizas", "cruce", "cruzado", "cruzada", "cruzados", "cruzadas",
  "cross", "crossbreed", "crossbred", "mix", "mixed", "x", "y",
]);

const BREED_ALIASES: [string, string][] = [
  ["pastor aleman", "german shepherd"],
  ["german shepherd", "german shepherd"],
  ["alsatian", "german shepherd"],
  ["husky siberiano", "husky"],
  ["siberian husky", "husky"],
  ["labrador retriever", "labrador"],
  ["pastor belga", "belgian shepherd"],
  ["belgian shepherd", "belgian shepherd"],
  ["bulldog frances", "french bulldog"],
  ["french bulldog", "french bulldog"],
  ["bulldog ingles", "english bulldog"],
  ["english bulldog", "english bulldog"],
  ["caniche", "poodle"],
  ["galgo", "greyhound"],
  ["bichon maltes", "maltese"],
  ["yorkshire terrier", "yorkshire"],
  ["jack russell terrier", "jack russell"],
  ["bodeguero", "jack russell"],
  ["podenco ibicenco", "ibizan hound"],
  ["ibizan hound", "ibizan hound"],
  ["pomerania", "pomeranian"],
  ["carlino", "pug"],
  ["cocker spaniel", "cocker"],
  ["pastor australiano", "australian shepherd"],
  ["australian shepherd", "australian shepherd"],
  ["dalmata", "dalmatian"],
  ["san bernardo", "saint bernard"],
  ["saint bernard", "saint bernard"],
  ["gran danes", "great dane"],
  ["great dane", "great dane"],
  ["shiba inu", "shiba"],
  ["comun europeo", "domestic shorthair"],
  ["domestic shorthair", "domestic shorthair"],
  ["europeo", "domestic shorthair"],
  ["siames", "siamese"],
  ["persa", "persian"],
  ["britanico de pelo corto", "british shorthair"],
  ["british shorthair", "british shorthair"],
];

export function breedTokens(value: string): string[] {
  let text = fold(value.replace(/[()[\]{}]/g, " ").replace(/×/g, " "));
  for (const [from, to] of BREED_ALIASES) {
    text = text.replace(new RegExp(`\\b${from}\\b`, "g"), to);
  }
  return text.split(" ").filter((token) => token && !CROSS_WORDS.has(token));
}

export function typedBreedsMatch(certificate: string, typed: string): boolean {
  const typedTokens = breedTokens(typed);
  if (!typedTokens.length) return false;
  const certificateTokens = new Set(breedTokens(certificate));
  return typedTokens.every((token) => certificateTokens.has(token));
}

export function confident(confidence: string | undefined): boolean {
  return confidence === "high" || confidence === "medium";
}
