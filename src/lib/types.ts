export type Confidence = "high" | "medium" | "low" | "unreadable";

export type DocRole =
  | "passport"
  | "cvs"
  | "awb"
  | "permit"
  | "other"
  | "export_certificate"
  | "anexo_c";

export type Outcome = "all_good" | "problems" | "needs_look";

export interface KeyDetails {
  microchip: string;
  rabiesDate: string;
  rabiesBatch: string;
  breed: string;
  dateOfBirth: string;
  sex: string;
  neutered: string;
}

export interface Seen {
  value: string | null;
  confidence: Confidence;
  raw?: string | null;
  page?: number;
  pageId?: string;
  documentId?: string;
  documentRole?: DocRole | string;
  filename?: string;
  ambiguous?: string[];
  workedOut?: boolean;
  reads?: string[];
  agreed?: boolean;
  handwritten?: boolean;
  implausible?: boolean;
}

export interface VaccineRow {
  disease: string | null;
  table?: string;
  row?: number;
  dateGiven: Seen;
  validUntil: Seen;
  vaccineName: Seen;
  manufacturer: Seen;
  batch: Seen;
}

export interface ParasiteRow {
  kind: "internal" | "external" | "unknown";
  date: Seen;
  product: Seen;
  manufacturer: Seen;
}

export interface PetFields {
  name: Seen;
  microchip: Seen;
  species: Seen;
  breed: Seen;
  sex: Seen;
  dateOfBirth: Seen;
  colour: Seen;
  rabies: VaccineRow[];
  otherVaccines: VaccineRow[];
  parasites: ParasiteRow[];
}

export interface DocExtraction {
  documentId: string;
  role: DocRole;
  filename: string;
  historical: boolean;
  docKind: string;
  certificateNumber: Seen;
  awbNumber: Seen;
  departureDate: Seen;
  arrivalDate: Seen;
  departureAirport: Seen;
  destinationAirport: Seen;
  destinationCountry: Seen;
  consignee: Seen;
  consignor: Seen;
  owner: Seen;
  permitNumber: Seen;
  permitValidFrom: Seen;
  permitValidUntil: Seen;
  permitPort: Seen;
  pets: PetFields[];
  unreadablePages: number[];
  notes: string[];
  chipSightings?: { value: string; page?: number; pageId?: string; confidence: Confidence; agreed?: boolean }[];
}

export interface PageRead {
  pageNumber: number;
  pageId: string;
  documentId: string;
  readable: boolean;
  orientation: "upright" | "rotated" | "unknown";
  rotateNeeded?: 0 | 90 | 180 | 270;
  handwritten?: boolean;
  spread?: boolean;
  docKind: string;
  historical: boolean;
  certificateNumber: string | null;
  awbNumber: string | null;
  departureDate: string | null;
  arrivalDate: string | null;
  departureAirport: string | null;
  destinationAirport: string | null;
  destinationCountry: string | null;
  consignee: string | null;
  consignor: string | null;
  owner: string | null;
  permitNumber: string | null;
  permitValidFrom: string | null;
  permitValidUntil: string | null;
  permitPort: string | null;
  issueDate?: string | null;
  executionDate?: string | null;
  pets: PagePet[];
  notes: string | null;
  fieldConfidence: Record<string, Confidence>;
  ambiguous?: Record<string, string[]>;
  regions?: FieldRegion[];
  departureDateWorkedOut?: boolean;
}

export interface FieldRegion {
  field: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PagePet {
  name: string | null;
  microchip: string | null;
  species: string | null;
  breed: string | null;
  sex: string | null;
  dateOfBirth: string | null;
  colour: string | null;
  rabies: PageVaccine[];
  otherVaccines: PageVaccine[];
  parasites: PageParasite[];
}

export interface PageVaccine {
  disease: string | null;
  table?: string;
  row?: number;
  dateGiven: string | null;
  validUntil: string | null;
  vaccineName: string | null;
  manufacturer: string | null;
  batch: string | null;
  confidence: Confidence;
  cells?: Partial<Record<"dateGiven" | "validUntil" | "vaccineName" | "manufacturer" | "batch", Confidence>>;
  readings?: Partial<Record<"dateGiven" | "validUntil" | "vaccineName" | "manufacturer" | "batch", string[]>>;
}

export interface PageParasite {
  kind: "internal" | "external" | "unknown";
  date: string | null;
  product: string | null;
  manufacturer: string | null;
  confidence: Confidence;
  table?: string;
  row?: number;
  cells?: Partial<Record<"date" | "product" | "manufacturer", Confidence>>;
}

export interface Finding {
  id: string;
  severity: "problem" | "warning" | "unreadable" | "missing" | "check";
  field: string;
  petLabel: string;
  certificateValue: string | null;
  earlierValue: string | null;
  earlierSource: string | null;
  messageEn: string;
  messageEs: string;
  pageId?: string;
  earlierPageId?: string;
  documentId?: string;
  earlierDocumentId?: string;
  fieldPath?: string;
  earlierFieldPath?: string;
  leftLabel?: string;
  rightLabel?: string;
  pictures?: { pageId: string; label: string; field: string; date?: string }[];
  paperValues?: { paper: string; value: string }[];
  rowDate?: string;
  confirmValues?: string[];
  region?: FieldRegion;
  earlierRegion?: FieldRegion;
}

export interface EyeConfirmation {
  field: string;
  paper: string;
  value: string;
  confirmedBy: string;
  confirmedAt: string;
}

export interface CheckResult {
  outcome: Outcome;
  findings: Finding[];
  pets: { label: string; microchip: string | null }[];
  summaryEn: string;
  summaryEs: string;
  eyeConfirmed?: EyeConfirmation[];
}

export function emptySeen(): Seen {
  return { value: null, confidence: "unreadable" };
}

export function seen(
  value: string | null | undefined,
  confidence: Confidence,
  extra: Partial<Seen> = {},
): Seen {
  const trimmed = value?.trim() ? value.trim() : null;
  return {
    value: trimmed,
    confidence: trimmed ? confidence : "unreadable",
    raw: value ?? null,
    ...extra,
  };
}
