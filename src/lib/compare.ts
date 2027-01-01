import {
  addDays,
  airportCode,
  breedTokens,
  formatDayMonthYear,
  neuteredStatus,
  typedBreedsMatch,
  compareIso,
  confident,
  countryCode,
  fold,
  nameTokens,
  namesClearlyDiffer,
  parasiteProductKey,
  normalizeAwb,
  normalizeBatch,
  normalizeChip,
  ownerNameOnly,
  ownerNames,
  parseDate,
  sameDate,
  sameText,
  batchLooksLikeDate,
} from "./normalize";
import { acceptDate } from "./validate";
import { looksLikeBreed } from "./verify";
import {
  sexGroup,
  levenshtein,
  similarText,
  speciesGroup,
  yearFromExecution,
} from "./normalize";
import { declaresSeveralAnimals, distinctChips, mergeAnimalPages } from "./extract";
import { renderMessage } from "./message";
import { readKeyDetails } from "./key-details";
import type {
  CheckResult,
  Confidence,
  DocExtraction,
  DocRole,
  Finding,
  KeyDetails,
  PageRead,
  ParasiteRow,
  PetFields,
  Seen,
  VaccineRow,
} from "./types";

export interface CompareInput {
  destination: string;
  documents: DocExtraction[];
  uploaded?: { role: string; read: boolean; filename: string; unreadPages?: number[] }[];
  typed?: KeyDetails | null;
  readOtherPapers?: boolean;
}

export type LiveTone = "match" | "problem" | "check";

export interface LiveRow {
  field: string;
  typed: string;
  certificate: string | null;
  tone: LiveTone;
  page: number;
  note?: string;
}

interface SourcePet {
  pet: PetFields;
  doc: DocExtraction;
}

const UAE_DOG_DISEASES = ["distemper", "parvovirus", "hepatitis", "leptospirosis"];
const UAE_CAT_DISEASES = ["panleukopenia", "rhinotracheitis", "calicivirus"];

export function markReadings(documents: DocExtraction[]): DocExtraction[] {
  return prepareDocuments(documents);
}

export function compareShipment(input: CompareInput): CheckResult {
  const findings: Finding[] = [];
  const docs = prepareDocuments(input.documents);
  const destination = (input.destination || "AE").toUpperCase();
  const uae = destination === "AE" || destination === "DXB" || destination === "UAE";

  const typed = readKeyDetails(input.typed);
  const certificateOnly = Boolean(typed) && input.readOtherPapers !== true;
  const passport = certificateOnly ? [] : currentDocs(docs, "passport");
  const cvs = certificateOnly ? [] : currentDocs(docs, "cvs");
  const awb = certificateOnly ? [] : currentDocs(docs, "awb");
  const permit = certificateOnly ? [] : currentDocs(docs, "permit");
  const exportCert = currentDocs(docs, "export_certificate");
  const anexo = docs.filter((doc) => doc.role === "anexo_c" || doc.docKind === "anexo_c");
  const history = certificateOnly ? [] : docs.filter((doc) => doc.historical || doc.role === "other");

  if (!certificateOnly) {
    requireDoc(findings, passport, "passport", "passport", "pet passport", "pasaporte", input.uploaded);
    requireDoc(findings, cvs, "cvs", "cvs", "CVS", "CVS", input.uploaded);
    requireDoc(findings, awb, "awb", "awb", "air waybill", "conocimiento aéreo", input.uploaded);
    if (uae) requireDoc(findings, permit, "permit", "permit", "UAE import permit", "permiso de importación de EAU", input.uploaded);
  }
  requireDoc(findings, exportCert, "export certificate", "export_certificate", "export health certificate", "certificado de exportación", input.uploaded);

  const unreadByFile = new Map((input.uploaded ?? []).map((doc) => [doc.filename, new Set(doc.unreadPages ?? [])]));
  for (const doc of docs) {
    const unread = unreadByFile.get(doc.filename) ?? new Set<number>();
    for (const page of doc.unreadablePages) {
      if (unread.has(page)) continue;
      findings.push(finding({
        severity: "unreadable",
        field: "page",
        messageEn: `${labelRole(doc.role)} page ${page} could not be read.`,
        messageEs: `No se pudo leer la página ${page} de ${labelRoleEs(doc.role)}.`,
        documentId: doc.documentId,
      }));
    }
  }

  for (const doc of input.uploaded ?? []) {
    if (!doc.unreadPages?.length) continue;
    findings.push(finding({
      severity: "unreadable",
      field: "page",
      messageEn: `${doc.filename}: ${pageList(doc.unreadPages)} could not be read.`,
      messageEs: `${doc.filename}: no se pudo leer ${pageList(doc.unreadPages)}.`,
    }));
  }

  if (exportCert.length === 0) {
    return finish(findings, [], docs);
  }

  const exportDoc = mergeDocs(exportCert, "export_certificate");
  const passportDoc = passport.length ? mergeDocs(passport, "passport") : null;
  const cvsDoc = cvs.length ? mergeDocs(cvs, "cvs") : null;
  const awbDoc = awb.length ? mergeDocs(awb, "awb") : null;
  const permitDoc = permit.length ? mergeDocs(permit, "permit") : null;

  if (!certificateOnly) {
    noteChipConflict(findings, passportDoc, "passport", "pasaporte");
    noteChipConflict(findings, cvsDoc, "CVS", "CVS");
  }
  noteChipConflict(findings, exportDoc, "export certificate", "certificado de exportación");
  noteCertificateConsistency(findings, exportDoc, certificateOnly ? [] : [passportDoc, cvsDoc, permitDoc]);

  const certificateUnread = (input.uploaded ?? []).some((doc) => doc.role === "export_certificate" && (doc.unreadPages?.length ?? 0) > 0)
    || exportDoc.unreadablePages.length > 0;
  const exportPets = exportDoc.pets.length ? exportDoc.pets : [blankPet()];
  const earlierPets = collectEarlierPets(passportDoc, cvsDoc, permitDoc);
  const used = new Set<number>();
  const petSummaries: { label: string; microchip: string | null }[] = [];
  const departureDate = firstDate(exportDoc.departureDate, awbDoc?.departureDate);

  exportPets.forEach((exportPet, index) => {
    const match = matchPet(exportPet, earlierPets, used);
    const label = petLabel(exportPet, index);
    petSummaries.push({ label, microchip: normalizeChip(exportPet.microchip.value) });
    if (certificateOnly && typed) {
      compareTypedPet(findings, label, exportPet, typed);
      compareCertificateRules(findings, label, exportPet, departureDate, uae, certificateUnread);
      return;
    }
    comparePet({
      findings,
      label,
      index,
      exportPet,
      exportDoc,
      earlier: match,
      passportDoc,
      cvsDoc,
      permitDoc,
      history,
      uae,
      departureDate,
      certificateUnread,
    });
    if (typed) compareTypedPet(findings, label, exportPet, typed);
  });

  if (certificateOnly) {
    const exportCountry = countryCode(exportDoc.destinationCountry.value || exportDoc.destinationAirport.value);
    if (uae && exportCountry && exportCountry !== "AE") {
      findings.push(finding({
        severity: "problem",
        field: "destination",
        certificateValue: exportDoc.destinationCountry.value || exportDoc.destinationAirport.value,
        earlierValue: "United Arab Emirates",
        earlierSource: "shipment destination",
        messageEn: "The export certificate destination is not the United Arab Emirates.",
        messageEs: "El destino del certificado de exportación no es Emiratos Árabes Unidos.",
        pageId: exportDoc.destinationCountry.pageId,
      }));
    }
  } else {
    compareShipmentFields(findings, exportDoc, awbDoc, permitDoc, cvsDoc, passportDoc, uae);
  }
  compareAnexo(findings, exportDoc, anexo);
  if (!certificateOnly) compareHistory(findings, exportDoc, history);

  return finish(findings, petSummaries, docs);
}

function certificateSure(seen: Seen | undefined): boolean {
  return Boolean(seen?.value) && confident(seen?.confidence) && seen?.agreed !== false;
}

function compareTypedPet(findings: Finding[], label: string, exportPet: PetFields, typed: KeyDetails) {
  compareTypedValue(findings, label, "microchip", exportPet.microchip, typed.microchip, (left, right) => normalizeChip(left) === normalizeChip(right) && (normalizeChip(left)?.length ?? 0) === 15);
  compareTypedValue(findings, label, "breed", exportPet.breed, typed.breed, (left, right) => typedBreedsMatch(left, right));
  if (exportPet.sex.value && sexGroup(exportPet.sex.value).group === "unknown") {
    findings.push(finding({
      severity: "check",
      field: "sex",
      petLabel: label,
      certificateValue: exportPet.sex.value,
      earlierValue: typed.sex,
      earlierSource: "typed details",
      messageEn: `${label}: Check this by eye. The certificate does not show male or female.`,
      messageEs: `${label}: Revíselo a ojo. El certificado no muestra macho o hembra.`,
      pageId: exportPet.sex.pageId,
    }));
  } else {
    compareTypedValue(findings, label, "sex", exportPet.sex, typed.sex, (left, right) => {
      const a = sexGroup(left);
      const b = sexGroup(right);
      return a.group !== "unknown" && a.group === b.group;
    });
  }
  if (typed.neutered === "yes" || typed.neutered === "no") {
    const certificateNeutered = neuteredStatus(exportPet.sex.value);
    if (certificateNeutered != null) {
      compareTypedValue(
        findings,
        label,
        "neutered",
        { ...exportPet.sex, value: certificateNeutered ? "yes" : "no" },
        typed.neutered,
        (left, right) => left === right,
      );
    }
  }
  compareTypedValue(findings, label, "date of birth", exportPet.dateOfBirth, typed.dateOfBirth, (left, right) => sameDate(left, right));
  const current = currentRabies([exportPet]);
  const rabiesDate = current.row?.dateGiven;
  const rabiesBatch = current.row?.batch;
  if (current.unread || !rabiesDate) {
    findings.push(finding({
      severity: "check",
      field: "rabies date",
      petLabel: label,
      earlierValue: typed.rabiesDate,
      earlierSource: "typed details",
      messageEn: `${label}: Check this by eye. The rabies date on the certificate is unsure.`,
      messageEs: `${label}: Revíselo a ojo. La fecha de rabia del certificado no es segura.`,
    }));
  } else {
    compareTypedValue(findings, label, "rabies date", rabiesDate, typed.rabiesDate, (left, right) => sameDate(left, right));
  }
  if (!rabiesBatch) {
    findings.push(finding({
      severity: "check",
      field: "rabies batch",
      petLabel: label,
      earlierValue: typed.rabiesBatch,
      earlierSource: "typed details",
      messageEn: `${label}: Check this by eye. The rabies batch on the certificate is unsure.`,
      messageEs: `${label}: Revíselo a ojo. El lote de rabia del certificado no es seguro.`,
    }));
  } else {
    compareTypedValue(findings, label, "rabies batch", rabiesBatch, typed.rabiesBatch, (left, right) => Boolean(normalizeBatch(left) && normalizeBatch(left) === normalizeBatch(right)));
  }
}

function compareTypedValue(
  findings: Finding[],
  label: string,
  field: string,
  exportSeen: Seen,
  typedValue: string,
  same: (left: string, right: string) => boolean,
) {
  const sure = certificateSure(exportSeen);
  if (exportSeen.value && same(exportSeen.value, typedValue) && sure) return;
  if (exportSeen.value && same(exportSeen.value, typedValue) && !sure) {
    findings.push(finding({
      severity: "warning",
      field,
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: typedValue,
      earlierSource: "typed details",
      messageEn: `${label}: ${field} matches the typed details. Read unsure.`,
      messageEs: `${label}: ${field} coincide con los datos escritos. Lectura poco segura.`,
      pageId: exportSeen.pageId,
      documentId: exportSeen.documentId,
    }));
    return;
  }
  const unsure = !sure;
  findings.push(finding({
    severity: unsure ? "check" : "problem",
    field,
    petLabel: label,
    certificateValue: exportSeen.value,
    earlierValue: typedValue,
    earlierSource: "typed details",
    messageEn: unsure
      ? `${label}: Check this by eye. The ${field} on the certificate is unsure.`
      : `${label}: the ${field} on the certificate does not match the typed details.`,
    messageEs: unsure
      ? `${label}: Revíselo a ojo. ${field} del certificado no es seguro.`
      : `${label}: ${field} del certificado no coincide con los datos escritos.`,
    pageId: exportSeen.pageId,
    documentId: exportSeen.documentId,
    fieldPath: field,
    leftLabel: "export certificate",
    rightLabel: "typed details",
  }));
}

function compareCertificateRules(
  findings: Finding[],
  label: string,
  exportPet: PetFields,
  departureDate: string | null,
  uae: boolean,
  certificateUnread: boolean,
) {
  const exportCurrent = currentRabies([exportPet]);
  if (exportCurrent.unread) {
    findings.push(finding({
      severity: "check",
      field: "rabies",
      petLabel: label,
      messageEn: `${label}: Check this by eye. The latest rabies entry could not be read.`,
      messageEs: `${label}: Revíselo a ojo. No se pudo leer la última anotación de rabia.`,
    }));
  }
  const validUntil = parseDate(exportCurrent.row?.validUntil.value);
  if (validUntil && departureDate && compareIso(validUntil, departureDate) < 0) {
    findings.push(finding({
      severity: "problem",
      field: "rabies valid until",
      petLabel: label,
      certificateValue: exportCurrent.row?.validUntil.value ?? null,
      earlierValue: departureDate,
      earlierSource: "departure date",
      messageEn: `${label}: rabies vaccination is not valid on the departure date.`,
      messageEs: `${label}: la vacuna de la rabia no está vigente en la fecha de salida.`,
    }));
  } else if (exportCurrent.row && !validUntil) {
    findings.push(finding({
      severity: "check",
      field: "rabies valid until",
      petLabel: label,
      certificateValue: exportCurrent.row.validUntil.value,
      messageEn: `${label}: Check this by eye. The rabies validity date is unsure.`,
      messageEs: `${label}: Revíselo a ojo. La fecha de validez de la rabia no es segura.`,
    }));
  }
  if (uae) {
    compareRequiredVaccines(findings, label, exportPet, departureDate, certificateUnread);
    compareParasites(findings, label, exportPet, null, null, departureDate, false);
  } else {
    compareParasitesLoose(findings, label, exportPet, null, null);
  }
}

export function livePageRows(typed: KeyDetails, page: PageRead): LiveRow[] {
  const pet = page.pets[0];
  if (!pet) return [];
  const rows: LiveRow[] = [];
  const add = (field: string, certificate: string | null, confidence: string | undefined, typedValue: string, same: (left: string, right: string) => boolean) => {
    if (!certificate && !confidence) return;
    const sure = Boolean(certificate) && confident(confidence) && confidence !== "low";
    const matched = Boolean(certificate && same(certificate, typedValue));
    const tone: LiveTone = matched ? "match" : !sure ? "check" : "problem";
    const shownCertificate = field.includes("date") ? formatDayMonthYear(certificate) || certificate : certificate;
    const shownTyped = field.includes("date") ? formatDayMonthYear(typedValue) || typedValue : typedValue;
    rows.push({
      field,
      typed: shownTyped,
      certificate: shownCertificate,
      tone,
      page: page.pageNumber,
      note: matched && !sure ? "read unsure" : undefined,
    });
  };
  add("microchip", pet.microchip, page.fieldConfidence.microchip, typed.microchip, (left, right) => normalizeChip(left) === normalizeChip(right));
  add("breed", pet.breed, page.fieldConfidence.breed, typed.breed, (left, right) => typedBreedsMatch(left, right));
  add("sex", pet.sex, page.fieldConfidence.sex, typed.sex, (left, right) => sexGroup(left).group !== "unknown" && sexGroup(left).group === sexGroup(right).group);
  add("date of birth", pet.dateOfBirth, page.fieldConfidence.dateOfBirth, typed.dateOfBirth, (left, right) => sameDate(left, right));
  const rabies = pet.rabies[pet.rabies.length - 1];
  if (rabies) {
    add("rabies date", rabies.dateGiven, rabies.cells?.dateGiven ?? rabies.confidence, typed.rabiesDate, (left, right) => sameDate(left, right));
    add("rabies batch", rabies.batch, rabies.cells?.batch ?? rabies.confidence, typed.rabiesBatch, (left, right) => Boolean(normalizeBatch(left) && normalizeBatch(left) === normalizeBatch(right)));
  }
  return rows;
}

function comparePet(args: {
  findings: Finding[];
  label: string;
  index: number;
  exportPet: PetFields;
  exportDoc: DocExtraction;
  earlier: SourcePet | null;
  passportDoc: DocExtraction | null;
  cvsDoc: DocExtraction | null;
  permitDoc: DocExtraction | null;
  history: DocExtraction[];
  uae: boolean;
  departureDate: string | null;
  certificateUnread: boolean;
}) {
  const { findings, label, exportPet, exportDoc, earlier, passportDoc, cvsDoc, permitDoc, uae, departureDate, certificateUnread } = args;
  const passportPet = passportDoc ? findPet(passportDoc, exportPet) : null;
  const cvsPet = cvsDoc ? findPet(cvsDoc, exportPet) : null;
  const permitPet = permitDoc ? findPet(permitDoc, exportPet) : null;

  if (passportDoc) compareChipAgainst(findings, label, exportPet.microchip, passportPet?.microchip, "passport", exportDoc);
  if (cvsDoc) compareChipAgainst(findings, label, exportPet.microchip, cvsPet?.microchip, "CVS", exportDoc);
  if (permitDoc) compareChipAgainst(findings, label, exportPet.microchip, permitPet?.microchip, "import permit", exportDoc);
  if (passportPet?.microchip.value && cvsPet?.microchip.value) {
    compareSeenPair(findings, label, "microchip", passportPet.microchip, cvsPet.microchip, "passport", "CVS", (value) => normalizeChip(value) ?? "");
  }

  compareIdentityAgainst(findings, label, "species", "especie", exportPet.species, passportPet?.species, "passport");
  compareIdentityAgainst(findings, label, "species", "especie", exportPet.species, cvsPet?.species, "CVS");
  compareBreedAgainst(findings, label, exportPet.breed, passportPet?.breed, "passport");
  compareBreedAgainst(findings, label, exportPet.breed, cvsPet?.breed, "CVS");
  compareBreedAgainst(findings, label, exportPet.breed, permitPet?.breed, "import permit");
  compareSexAgainst(findings, label, exportPet.sex, passportPet?.sex, "passport");
  compareSexAgainst(findings, label, exportPet.sex, cvsPet?.sex, "CVS");
  compareDateAgainst(findings, label, "date of birth", "fecha de nacimiento", exportPet.dateOfBirth, passportPet?.dateOfBirth, "passport", true);
  compareDateAgainst(findings, label, "date of birth", "fecha de nacimiento", exportPet.dateOfBirth, cvsPet?.dateOfBirth, "CVS", false);

  const exportCurrent = currentRabies([exportPet]);
  if (exportCurrent.unread) {
    findings.push(finding({
      severity: "unreadable",
      field: "rabies",
      petLabel: label,
      messageEn: `${label}: The latest rabies entry could not be read.`,
      messageEs: `${label}: no se pudo leer la última anotación de rabia.`,
    }));
  }
  const exportRabies = exportCurrent.unread ? null : exportCurrent.row;
  if (passportDoc) compareRabiesAgainst(findings, label, exportRabies, passportPet, "passport", departureDate, true);
  if (cvsDoc) compareRabiesAgainst(findings, label, exportRabies, cvsPet, "CVS", departureDate, true);
  const passportBatch = passportPet ? currentRabies([passportPet]).row?.batch : undefined;
  const cvsBatch = cvsPet ? currentRabies([cvsPet]).row?.batch : undefined;
  for (const row of exportPet.rabies) {
    if (passportBatch?.value && row.batch.value && normalizeBatch(row.batch.value) !== normalizeBatch(passportBatch.value)) {
      compareBatch(findings, label, row.batch, passportBatch, "passport");
    }
    if (cvsBatch?.value && row.batch.value && normalizeBatch(row.batch.value) !== normalizeBatch(cvsBatch.value)) {
      compareBatch(findings, label, row.batch, cvsBatch, "CVS");
    }
  }
  compareRabiesPapers(findings, label, passportPet, cvsPet);
  void earlier;

  if (uae) {
    compareRequiredVaccines(findings, label, exportPet, departureDate, certificateUnread);
    compareParasites(findings, label, exportPet, cvsPet, passportPet, departureDate);
  } else {
    compareParasitesLoose(findings, label, exportPet, cvsPet, passportPet);
  }

}

function compareShipmentFields(
  findings: Finding[],
  exportDoc: DocExtraction,
  awbDoc: DocExtraction | null,
  permitDoc: DocExtraction | null,
  cvsDoc: DocExtraction | null,
  passportDoc: DocExtraction | null,
  uae: boolean,
) {
  if (awbDoc) {
    compareExact(findings, "AWB number", "número de AWB", exportDoc.awbNumber, awbDoc.awbNumber, normalizeAwb, true);
    const awbDate = workedAwbDate(awbDoc);
    compareDateField(findings, "Shipment", "departure date", "fecha de salida", exportDoc.departureDate, awbDate, true);
    if (awbDate.workedOut && awbDate.value && !sameDate(exportDoc.departureDate.value, awbDate.value) && !findings.some((item) => item.field === "departure date" && item.severity === "warning")) {
      findings.push(finding({
        severity: "warning",
        field: "departure date",
        certificateValue: exportDoc.departureDate.value,
        earlierValue: awbDate.value,
        earlierSource: "air waybill",
        messageEn: `The air waybill flight date was printed without a year. The year ${awbDate.value.slice(-4)} was taken from the waybill execution date.`,
        messageEs: `La fecha de vuelo del conocimiento aéreo no tenía año. El año ${awbDate.value.slice(-4)} se tomó de la fecha de emisión del conocimiento.`,
        pageId: awbDate.pageId,
      }));
    }
    compareAirport(findings, "destination airport", "aeropuerto de destino", exportDoc.destinationAirport, awbDoc.destinationAirport);
    compareAirport(findings, "departure airport", "aeropuerto de salida", exportDoc.departureAirport, awbDoc.departureAirport, false);
    noteAwbConsignee(findings, exportDoc.consignee, awbDoc.consignee);
  } else {
    missingValue(findings, "AWB number", "número de AWB", exportDoc.awbNumber, "air waybill");
  }

  const ownerSources: { seen: Seen; source: string }[] = [];
  if (cvsDoc?.owner.value) ownerSources.push({ seen: cvsDoc.owner, source: "CVS" });
  else if (cvsDoc?.consignee.value) ownerSources.push({ seen: cvsDoc.consignee, source: "CVS" });
  if (passportDoc?.owner.value) ownerSources.push({ seen: passportDoc.owner, source: "passport" });
  compareOwners(findings, exportDoc.consignee.value ? exportDoc.consignee : exportDoc.owner, ownerSources);

  if (uae && permitDoc) {
    const arrival = firstDate(permitDoc.arrivalDate, awbDoc?.arrivalDate, exportDoc.arrivalDate, exportDoc.departureDate, awbDoc?.departureDate);
    const validUntil = parseDate(permitDoc.permitValidUntil.value);
    const validFrom = parseDate(permitDoc.permitValidFrom.value);
    if (!confident(permitDoc.permitValidUntil.confidence) || !validUntil) {
      findings.push(finding({
        severity: "unreadable",
        field: "permit validity",
        messageEn: "The import permit validity date could not be read confidently.",
        messageEs: "No se pudo leer con seguridad la fecha de validez del permiso.",
        documentId: permitDoc.documentId,
        pageId: permitDoc.permitValidUntil.pageId,
      }));
    } else if (!arrival) {
      findings.push(finding({
        severity: "unreadable",
        field: "arrival date",
        messageEn: "The arrival or departure date could not be read, so the permit window cannot be checked.",
        messageEs: "No se pudo leer la fecha de llegada o salida, así que no se puede comprobar el permiso.",
      }));
    } else {
      if (compareIso(arrival, validUntil) > 0 || (validFrom && compareIso(arrival, validFrom) < 0)) {
        findings.push(finding({
          severity: "problem",
          field: "permit validity",
          certificateValue: arrival,
          earlierValue: `${validFrom ?? "?"} to ${validUntil}`,
          earlierSource: "import permit",
          messageEn: "The arrival date is outside the import permit validity.",
          messageEs: "La fecha de llegada queda fuera de la validez del permiso.",
        }));
      }
    }
    if (permitDoc.destinationAirport.value && (exportDoc.destinationAirport.value || awbDoc?.destinationAirport.value)) {
      compareAirport(
        findings,
        "permit port of entry",
        "puerto de entrada del permiso",
        permitDoc.permitPort.value ? permitDoc.permitPort : permitDoc.destinationAirport,
        exportDoc.destinationAirport.value ? exportDoc.destinationAirport : awbDoc!.destinationAirport,
        false,
      );
    }
  }

  const exportCountry = countryCode(exportDoc.destinationCountry.value || exportDoc.destinationAirport.value);
  if (uae && exportCountry && exportCountry !== "AE") {
    findings.push(finding({
      severity: "problem",
      field: "destination",
      certificateValue: exportDoc.destinationCountry.value || exportDoc.destinationAirport.value,
      earlierValue: "United Arab Emirates",
      earlierSource: "shipment destination",
      messageEn: "The export certificate destination is not the United Arab Emirates.",
      messageEs: "El destino del certificado de exportación no es Emiratos Árabes Unidos.",
      pageId: exportDoc.destinationCountry.pageId,
    }));
  }
}

function compareAnexo(findings: Finding[], exportDoc: DocExtraction, anexo: DocExtraction[]) {
  if (anexo.length === 0) {
    findings.push(finding({
      severity: "warning",
      field: "Anexo C",
      messageEn: "Anexo C was not found. If it came with the certificate, add it and check again.",
      messageEs: "No se encontró el Anexo C. Si venía con el certificado, súbalo y vuelva a comprobar.",
    }));
    return;
  }
  const anexoDoc = mergeDocs(anexo, "anexo_c");
  if (!exportDoc.certificateNumber.value || !confident(exportDoc.certificateNumber.confidence)) {
    findings.push(finding({
      severity: "unreadable",
      field: "certificate number",
      messageEn: "The export certificate number could not be read confidently.",
      messageEs: "No se pudo leer con seguridad el número del certificado de exportación.",
      pageId: exportDoc.certificateNumber.pageId,
    }));
    return;
  }
  if (!anexoDoc.certificateNumber.value || !confident(anexoDoc.certificateNumber.confidence)) {
    findings.push(finding({
      severity: "unreadable",
      field: "Anexo C certificate number",
      messageEn: "The certificate number on Anexo C could not be read confidently.",
      messageEs: "No se pudo leer con seguridad el número de certificado del Anexo C.",
      pageId: anexoDoc.certificateNumber.pageId,
    }));
    return;
  }
  const left = fold(exportDoc.certificateNumber.value).replace(/ /g, "");
  const right = fold(anexoDoc.certificateNumber.value).replace(/ /g, "");
  if (left !== right) {
    findings.push(finding({
      severity: "problem",
      field: "certificate number",
      certificateValue: anexoDoc.certificateNumber.value,
      earlierValue: exportDoc.certificateNumber.value,
      earlierSource: "export certificate",
      messageEn: "Anexo C quotes a different certificate number.",
      messageEs: "El Anexo C cita un número de certificado distinto.",
      pageId: anexoDoc.certificateNumber.pageId,
    }));
  }
}

function compareHistory(findings: Finding[], exportDoc: DocExtraction, history: DocExtraction[]) {
  for (const doc of history) {
    if (doc.role === "export_certificate") continue;
    for (const pet of doc.pets) {
      const chip = normalizeChip(pet.microchip.value);
      if (!chip || !confident(pet.microchip.confidence)) continue;
      const match = exportDoc.pets.some((item) => normalizeChip(item.microchip.value) === chip);
      if (!match && exportDoc.pets.some((item) => normalizeChip(item.microchip.value))) {
        findings.push(finding({
          severity: "warning",
          field: "historical microchip",
          earlierValue: pet.microchip.value,
          earlierSource: doc.filename,
          certificateValue: exportDoc.pets[0]?.microchip.value ?? null,
          messageEn: "An older document shows a different microchip. It was not used as the current vaccine record.",
          messageEs: "Un documento anterior muestra otro microchip. No se usó como registro actual de vacunas.",
        }));
      }
    }
  }
}

function chipLengthNote(left: string | null | undefined, right: string | null | undefined): string {
  const a = left ?? "";
  const b = right ?? "";
  if (!a || !b || a.length === b.length) return "";
  if (a.length < b.length) return " Missing a digit.";
  return " Extra digit.";
}

function noteCertificateConsistency(findings: Finding[], exportDoc: DocExtraction, earlierDocs: (DocExtraction | null)[]) {
  const sightings = (exportDoc.chipSightings ?? []).filter((item) => normalizeChip(item.value));
  const distinct = [...new Map(sightings.map((item) => [normalizeChip(item.value)!, item])).values()];
  if (distinct.length > 1) {
    const listed = sightings.map((item) => `page ${item.page ?? "?"} ${item.value}`).join(", ");
    findings.push(finding({
      severity: "problem",
      field: "microchip",
      certificateValue: distinct[0].value,
      earlierValue: distinct[1].value,
      earlierSource: "export certificate",
      leftLabel: `Certificate page ${sightings[0]?.page ?? ""}`.trim(),
      rightLabel: `Certificate page ${sightings.find((item) => item.page !== sightings[0]?.page)?.page ?? ""}`.trim(),
      paperValues: sightings.map((item) => ({ paper: `Certificate page ${item.page ?? "?"}`.trim(), value: item.value })),
      messageEn: `The certificate shows two different microchips: ${listed}. ${earlierDocs.filter(Boolean).map((doc) => {
        const chip = doc!.pets[0]?.microchip.value;
        if (!chip) return "";
        const label = doc!.role === "cvs" ? "CVS" : doc!.role === "permit" ? "Import permit" : "Passport";
        return `${label}: ${chip}`;
      }).filter(Boolean).join(". ")}.`,
      messageEs: `El certificado muestra dos microchips distintos: ${listed}.`,
      pageId: sightings[0]?.pageId,
      earlierPageId: sightings.find((item) => item.pageId && item.pageId !== sightings[0]?.pageId)?.pageId,
      pictures: sightings.filter((item) => item.pageId).map((item) => ({ pageId: item.pageId!, label: `export certificate page ${item.page ?? ""}`.trim(), field: "microchip" })),
    }));
  }
  const othersFull = earlierDocs.filter(Boolean).every((doc) => {
    const chip = normalizeChip(doc!.pets[0]?.microchip.value);
    return !chip || chip.length === 15;
  });
  for (const sighting of sightings) {
    const digits = normalizeChip(sighting.value) ?? "";
    if (digits.length === 15) continue;
    const confirmed = sighting.agreed !== false || othersFull;
    findings.push(finding({
      severity: confirmed ? "problem" : "check",
      field: "microchip format",
      certificateValue: sighting.value,
      messageEn: `Microchip on certificate page ${sighting.page ?? "?"} has ${digits.length} digits, it should have 15.`,
      messageEs: `El microchip tiene ${digits.length} dígitos y debe tener 15.`,
      pageId: sighting.pageId,
      pictures: sighting.pageId ? [{ pageId: sighting.pageId, label: `export certificate page ${sighting.page ?? ""}`.trim(), field: "microchip" }] : undefined,
    }));
  }
  const rows = exportDoc.pets.flatMap((pet) => [...pet.rabies, ...pet.otherVaccines]);
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const left = rows[i];
      const right = rows[j];
      const sameProduct = Boolean(left.vaccineName.value && right.vaccineName.value && sameText(left.vaccineName.value, right.vaccineName.value));
      const sameDay = Boolean(parseDate(left.dateGiven.value) && parseDate(left.dateGiven.value) === parseDate(right.dateGiven.value));
      const leftBatch = normalizeBatch(left.batch.value);
      const rightBatch = normalizeBatch(right.batch.value);
      if (!sameProduct || !sameDay || !leftBatch || !rightBatch || leftBatch === rightBatch) continue;
      findings.push(finding({
        severity: "problem",
        field: "rabies batch",
        certificateValue: left.batch.value,
        earlierValue: right.batch.value,
        earlierSource: "export certificate",
        messageEn: `The certificate shows the same vaccine product on the same date with two different batches. Export certificate: ${left.batch.value} and ${right.batch.value}. ${earlierDocs.filter(Boolean).map((doc) => {
        const batch = currentRabies(doc!.pets).row?.batch.value;
        if (!batch) return "";
        const label = doc!.role === "cvs" ? "CVS" : doc!.role === "permit" ? "Import permit" : "Passport";
        const unsure = currentRabies(doc!.pets).row?.batch.confidence !== "high";
        const rabiesBatch = left.disease && /rabies|rabia/i.test(left.disease) ? left.batch.value : right.batch.value;
        if (unsure) return `${label}: ${batch} (unsure reading)`;
        return `${label}: ${batch}${normalizeBatch(batch) === normalizeBatch(rabiesBatch) ? " (matches the certificate)" : " (does not match the certificate)"}`;
      }).filter(Boolean).join(". ")}.`,
        messageEs: `El certificado muestra el mismo producto en la misma fecha con dos lotes distintos: ${left.batch.value} y ${right.batch.value}.`,
        pageId: left.batch.pageId,
        earlierPageId: right.batch.pageId,
        pictures: [left.batch.pageId, right.batch.pageId].filter((pageId): pageId is string => Boolean(pageId)).map((pageId) => ({ pageId, label: "export certificate", field: "rabies batch" })),
      }));
      return;
    }
  }
}

function foldFieldProblems(findings: Finding[]): Finding[] {
  const problems = findings.filter((item) => item.severity === "problem");
  return findings.filter((item) => {
    if (item.severity === "problem") return true;
    const handwrittenOnly = /handwriting reads/i.test(item.messageEn) && item.severity === "check";
    if (handwrittenOnly) return true;
    return !problems.some((problem) => problem.field === item.field && (problem.petLabel === item.petLabel || !problem.petLabel || !item.petLabel));
  }).flatMap((item, index, kept) => {
    if (item.severity !== "problem") return [item];
    const same = kept.filter((other) => other.severity === "problem" && other.field === item.field);
    const preferred = same.find((other) => /Passport:|CVS:|Import permit:/.test(other.messageEn)) ?? same[0];
    if (preferred !== item) return [];
    const extras = findings.filter((other) => other !== item && other.field === item.field);
    const pictures = [...(item.pictures ?? pictureList(item)), ...extras.flatMap((other) => other.pictures ?? pictureList(other))].filter((picture, pictureIndex, all) => all.findIndex((other) => other.pageId === picture.pageId && other.label === picture.label) === pictureIndex);
    const earlierSource = extras.map((other) => other.earlierSource).find((source) => source && /passport|CVS|permit/i.test(source)) ?? item.earlierSource;
    const papers = extras.flatMap((other) => other.paperValues ?? []);
    const listed = papers.length && !/Passport:|CVS:|Import permit:/.test(item.messageEn)
      ? ` ${papers.map((paper) => `${paper.paper}: ${paper.value}`).join(". ")}.`
      : "";
    return [{ ...item, pictures, earlierSource, paperValues: item.paperValues ?? (papers.length ? papers : item.paperValues), messageEn: sentence(`${item.messageEn}${listed}`) }];
  });
}

function dedupeFindings(findings: Finding[]): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const item of findings) {
    if (item.severity !== "unreadable" && item.severity !== "missing") {
      out.push(item);
      continue;
    }
    const key = `${item.petLabel}|${item.field}|${item.severity}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function noteChipConflict(findings: Finding[], doc: DocExtraction | null, en: string, es: string) {
  if (!doc) return;
  if (doc.role === "export_certificate" && doc.pets.length < 2) return;
  const chips = distinctChips(doc.pets);
  if (chips.length < 2) return;
  if (!declaresSeveralAnimals(doc.pets) && doc.role !== "passport") return;
  findings.push(finding({
    severity: "unreadable",
    field: "microchip",
    earlierValue: chips.join(" / "),
    earlierSource: en,
    messageEn: `The ${en} shows more than one microchip, so the pages were not merged. Needs a look.`,
    messageEs: `El ${es} muestra más de un microchip, así que no se unieron las páginas. Hay que revisarlo.`,
    documentId: doc.documentId,
  }));
}

function workedAwbDate(awbDoc: DocExtraction): Seen {
  const current = awbDoc.departureDate;
  if (parseDate(current.value)) return current;
  const execution = awbDoc.arrivalDate.value;
  const worked = yearFromExecution(current.value, execution);
  if (!worked) return current;
  return { ...current, value: worked.value, workedOut: worked.workedOut };
}

function uncertain(seenValue: Seen | undefined): boolean {
  if (!seenValue) return true;
  return seenValue.confidence !== "high" || Boolean(seenValue.ambiguous?.length);
}

function handwritten(seenValue: Seen | undefined): boolean {
  return seenValue?.documentRole === "cvs" || seenValue?.handwritten === true;
}

function differenceSeverity(left: Seen, right: Seen): "problem" | "check" {
  if (handwritten(left) || handwritten(right)) return "check";
  if (left.confidence !== "high" || right.confidence !== "high") return "check";
  if (left.agreed === false || right.agreed === false) return "check";
  return uncertain(left) || uncertain(right) ? "check" : "problem";
}

function digitDiffs(left: string | null | undefined, right: string | null | undefined): number {
  const a = normalizeChip(left) ?? "";
  const b = normalizeChip(right) ?? "";
  if (!a || !b) return Math.max(a.length, b.length);
  if (a.length !== b.length) return levenshtein(a, b);
  let count = 0;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) count++;
  return count;
}

function digitWord(count: number): string {
  if (count === 1) return "one digit";
  if (count === 2) return "two digits";
  return `${count} digits`;
}

function compareChipAgainst(
  findings: Finding[],
  label: string,
  exportChip: Seen,
  earlier: Seen | undefined,
  source: string,
  exportDoc: DocExtraction,
) {
  if (!earlier) {
    if (source === "import permit") return;
    findings.push(finding({
      severity: "unreadable",
      field: "microchip",
      petLabel: label,
      certificateValue: exportChip.value,
      earlierSource: source,
      messageEn: `${label}: the ${source} had no readable microchip to compare.`,
      messageEs: `${label}: ${source} no tenía un microchip legible para comparar.`,
      pageId: exportChip.pageId,
      documentId: exportDoc.documentId,
    }));
    return;
  }
  if (!exportChip.value) {
    findings.push(finding({
      severity: "unreadable",
      field: "microchip",
      petLabel: label,
      certificateValue: exportChip.value,
      earlierValue: earlier.value,
      earlierSource: source,
      messageEn: `${label}: the microchip on the export certificate could not be read confidently.`,
      messageEs: `${label}: no se pudo leer con seguridad el microchip del certificado de exportación.`,
      pageId: exportChip.pageId,
      earlierPageId: earlier.pageId,
      documentId: exportDoc.documentId,
      fieldPath: "microchip",
    }));
    return;
  }
  if (!earlier.value) {
    findings.push(finding({
      severity: "unreadable",
      field: "microchip",
      petLabel: label,
      certificateValue: exportChip.value,
      earlierValue: earlier.value,
      earlierSource: source,
      messageEn: `${label}: the microchip on the ${source} could not be read.`,
      messageEs: `${label}: no se pudo leer el microchip en ${source}.`,
      pageId: exportChip.pageId,
      earlierPageId: earlier.pageId,
      documentId: earlier.documentId,
    }));
    return;
  }
  const exportDigits = normalizeChip(exportChip.value);
  const earlierDigits = normalizeChip(earlier.value);
  const short = !exportDigits || exportDigits.length !== 15 || !earlierDigits || earlierDigits.length !== 15;
  if (exportDigits && exportDigits === earlierDigits && !short) return;
  const diffs = digitDiffs(exportChip.value, earlier.value);
  const lengthNote = chipLengthNote(exportDigits, earlierDigits);
  const severity = handwritten(earlier) || !accepted(earlier) ? "check" : "problem";
  findings.push(finding({
    severity,
    field: "microchip",
    petLabel: label,
    certificateValue: exportChip.value,
    earlierValue: earlier.value,
    earlierSource: source,
    messageEn: severity === "check"
      ? handwritten(earlier) && diffs > 0 && diffs <= 2
        ? `${label}: Check this by eye. The ${source} handwriting reads ${digitWord(diffs)} differently.`
        : `${label}: Check this by eye. The microchip on the certificate and the ${source} do not agree.${lengthNote}`
      : `${label}: the microchip does not match the ${source}.${lengthNote}`,
    messageEs: severity === "check"
      ? `${label}: Revíselo a ojo. El microchip del certificado y de ${source} no coincide.`
      : `${label}: el microchip no coincide con ${source}.`,
    pageId: exportChip.pageId,
    earlierPageId: earlier.pageId,
    documentId: exportDoc.documentId,
    earlierDocumentId: earlier.documentId,
    fieldPath: "pets.0.microchip",
    earlierFieldPath: "pets.0.microchip",
    leftLabel: "export certificate",
    rightLabel: source,
  }));
}

function compareSeenPair(
  findings: Finding[],
  label: string,
  field: string,
  left: Seen,
  right: Seen,
  leftSource: string,
  rightSource: string,
  normalize: (value: string | null) => string,
) {
  if (!left.value || !right.value) return;
  if (normalize(left.value) === normalize(right.value)) return;
  const severity = differenceSeverity(left, right);
  findings.push(finding({
    severity,
    field,
    petLabel: label,
    certificateValue: left.value,
    earlierValue: right.value,
    earlierSource: `${leftSource} and ${rightSource}`,
    leftLabel: leftSource,
    rightLabel: rightSource,
    messageEn: severity === "check"
      ? `${label}: Check this by eye. The ${field} on the ${leftSource} and the ${rightSource} do not agree.`
      : `${label}: the ${field} on the ${leftSource} does not match the ${rightSource}.`,
    messageEs: severity === "check"
      ? `${label}: Revíselo a ojo. ${field} no coincide entre ${leftSource} y ${rightSource}.`
      : `${label}: ${field} no coincide entre ${leftSource} y ${rightSource}.`,
    pageId: left.pageId,
    earlierPageId: right.pageId,
    documentId: left.documentId,
    earlierDocumentId: right.documentId,
  }));
}

function compareIdentityAgainst(
  findings: Finding[],
  label: string,
  en: string,
  es: string,
  exportSeen: Seen,
  earlier: Seen | undefined,
  source: string,
) {
  if (!earlier?.value) return;
  compareIdentity(findings, label, en, exportSeen, earlier, en, es, source);
}

function compareBreedAgainst(findings: Finding[], label: string, exportSeen: Seen, earlier: Seen | undefined, source: string) {
  if (!earlier?.value) return;
  if (!looksLikeBreed(earlier.value)) {
    compareBreed(findings, label, exportSeen, earlier, source);
    return;
  }
  compareBreed(findings, label, exportSeen, earlier, source);
}

function compareSexAgainst(findings: Finding[], label: string, exportSeen: Seen, earlier: Seen | undefined, source: string) {
  if (!earlier?.value) return;
  compareSex(findings, label, exportSeen, earlier, source);
}

function compareDateAgainst(
  findings: Finding[],
  label: string,
  en: string,
  es: string,
  exportSeen: Seen,
  earlier: Seen | undefined,
  source: string,
  required: boolean,
) {
  if (!earlier?.value && !required) return;
  compareDateField(findings, label, en, es, exportSeen, earlier, required, source);
}

function compareIdentity(
  findings: Finding[],
  label: string,
  field: string,
  exportSeen: Seen,
  earlier: Seen | undefined,
  en: string,
  es: string,
  source = "passport",
) {
  if (!exportSeen.value || !confident(exportSeen.confidence)) {
    findings.push(unreadableField(label, en, es, exportSeen));
    return;
  }
  if (!earlier?.value || !confident(earlier.confidence)) {
    findings.push(finding({
      severity: "unreadable",
      field: en,
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierSource: source,
      messageEn: `${label}: ${en} could not be read confidently on the ${source}.`,
      messageEs: `${label}: no se pudo leer con seguridad ${es} en ${source}.`,
    }));
    return;
  }
  if (field === "species") {
    const a = speciesGroup(exportSeen.value);
    const b = speciesGroup(earlier.value);
    if (a === "unknown" || b === "unknown") {
      findings.push(unreadableField(label, en, es, exportSeen));
      return;
    }
    if (a !== b) {
      findings.push(mismatch(label, en, exportSeen, earlier, true));
    }
    return;
  }
  if (fold(exportSeen.value) !== fold(earlier.value) && !similarText(exportSeen.value, earlier.value)) {
    findings.push(mismatch(label, en, exportSeen, earlier, true));
  }
}

function compareBreed(findings: Finding[], label: string, exportSeen: Seen, earlier: Seen | undefined, source = "passport") {
  if (earlier?.value && !looksLikeBreed(earlier.value)) {
    earlier = { ...earlier, value: null, confidence: "unreadable" };
  }
  if (exportSeen.value && !looksLikeBreed(exportSeen.value)) {
    exportSeen = { ...exportSeen, value: null, confidence: "unreadable" };
  }
  if (!exportSeen.value || !confident(exportSeen.confidence)) {
    findings.push(unreadableField(label, "breed", "raza", exportSeen));
    return;
  }
  if (!earlier?.value) {
    findings.push(finding({
      severity: "unreadable",
      field: "breed",
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierSource: source,
      messageEn: `${label}: breed could not be read on the ${source}.`,
      messageEs: `${label}: no se pudo leer la raza en ${source}.`,
    }));
    return;
  }
  const a = breedTokens(exportSeen.value);
  const b = breedTokens(earlier.value);
  if (a.join(" ") === b.join(" ")) return;
  const aSet = new Set(a);
  const bSet = new Set(b);
  const extra = a.filter((token) => !bSet.has(token)).concat(b.filter((token) => !aSet.has(token)));
  if (extra.length > 0 && similarText(exportSeen.value, earlier.value)) {
    findings.push(finding({
      severity: "warning",
      field: "breed",
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: sourceLabel(earlier),
      messageEn: `${label}: the breed spelling is close but not the same.`,
      messageEs: `${label}: la raza está escrita de forma parecida, pero no igual.`,
    }));
    return;
  }
  if (extra.length > 0 && (exportSeen.confidence === "low" || earlier.confidence === "low" || exportSeen.confidence === "unreadable" || earlier.confidence === "unreadable")) {
    findings.push(finding({
      severity: "check",
      field: "breed",
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: sourceLabel(earlier),
      messageEn: `${label}: Check this by eye. The breed was not read confidently on both papers.`,
      messageEs: `${label}: Revíselo a ojo. La raza no se leyó con seguridad en ambos papeles.`,
    }));
    return;
  }
  if (extra.length > 0) {
    const confidentPrinted = exportSeen.confidence === "high" && earlier.confidence === "high" && !handwritten(exportSeen) && !handwritten(earlier);
    findings.push(finding({
      severity: confidentPrinted ? "problem" : "check",
      field: "breed",
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: sourceLabel(earlier),
      messageEn: confidentPrinted ? `${label}: the breed does not match.` : `${label}: Check this by eye. The breed does not match.`,
      messageEs: `${label}: la raza no coincide.`,
      pageId: exportSeen.pageId,
      fieldPath: "breed",
    }));
    return;
  }
  if (!similarText(exportSeen.value, earlier.value)) {
    findings.push(mismatch(label, "breed", exportSeen, earlier, true));
  }
}

function compareSex(findings: Finding[], label: string, exportSeen: Seen, earlier: Seen | undefined, source = "passport") {
  if (!exportSeen.value || !confident(exportSeen.confidence) || sexGroup(exportSeen.value).group === "unknown") {
    findings.push(unreadableField(label, "sex", "sexo", exportSeen));
    return;
  }
  if (!earlier?.value || !confident(earlier.confidence)) {
    findings.push(finding({
      severity: "unreadable",
      field: "sex",
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierSource: source,
      messageEn: `${label}: sex could not be read confidently on the ${source}.`,
      messageEs: `${label}: no se pudo leer con seguridad el sexo en ${source}.`,
    }));
    return;
  }
  const a = sexGroup(exportSeen.value);
  const b = sexGroup(earlier.value);
  if (a.group === "unknown" || b.group === "unknown") {
    if (fold(exportSeen.value) !== fold(earlier.value)) {
      findings.push(finding({
        severity: "warning",
        field: "sex",
        petLabel: label,
        certificateValue: exportSeen.value,
        earlierValue: earlier.value,
        earlierSource: sourceLabel(earlier),
        messageEn: `${label}: the sex wording differs.`,
        messageEs: `${label}: el sexo está escrito de otra forma.`,
      }));
    }
    return;
  }
  if (a.group !== b.group) {
    findings.push(mismatch(label, "sex", exportSeen, earlier, true));
  }
}

function compareRabiesAgainst(
  findings: Finding[],
  label: string,
  exportRabies: VaccineRow | null,
  earlierPet: PetFields | null,
  source: string,
  departureDate: string | null,
  required: boolean,
) {
  if (!earlierPet && !required) return;
  if (earlierPet) {
    const current = currentRabies([earlierPet]);
    if (current.unread) {
      findings.push(finding({
        severity: "unreadable",
        field: "rabies",
        petLabel: label,
        earlierSource: source,
        messageEn: `${label}: The latest rabies entry could not be read on the ${source}.`,
        messageEs: `${label}: no se pudo leer la última anotación de rabia en ${source}.`,
      }));
      return;
    }
    compareRabies(findings, label, exportRabies, current.row, departureDate, source);
    return;
  }
  compareRabies(findings, label, exportRabies, null, departureDate, source);
}

function compareRabiesPapers(findings: Finding[], label: string, passportPet: PetFields | null, cvsPet: PetFields | null) {
  const passportRabies = passportPet ? latestRabies([passportPet]) : null;
  const cvsRabies = cvsPet ? latestRabies([cvsPet]) : null;
  if (!passportRabies || !cvsRabies) return;
  const dateShaped = batchLooksLikeDate(passportRabies.batch.value) || batchLooksLikeDate(cvsRabies.batch.value);
  const alreadyNoted = findings.some((item) => item.petLabel === label && item.field === "rabies batch" && /sticker code/.test(item.messageEn));
  if (!dateShaped && !alreadyNoted) {
    compareSeenPair(findings, label, "rabies batch", passportRabies.batch, cvsRabies.batch, "passport", "CVS", (value) => normalizeBatch(value) ?? "");
  }
  if (parseDate(passportRabies.dateGiven.value) && parseDate(cvsRabies.dateGiven.value) && parseDate(passportRabies.dateGiven.value) !== parseDate(cvsRabies.dateGiven.value)) {
    compareSeenPair(findings, label, "rabies date", passportRabies.dateGiven, cvsRabies.dateGiven, "passport", "CVS", (value) => parseDate(value) ?? value ?? "");
  }
  if (parseDate(passportRabies.validUntil.value) && parseDate(cvsRabies.validUntil.value) && parseDate(passportRabies.validUntil.value) !== parseDate(cvsRabies.validUntil.value)) {
    compareSeenPair(findings, label, "rabies valid until", passportRabies.validUntil, cvsRabies.validUntil, "passport", "CVS", (value) => parseDate(value) ?? value ?? "");
  }
}

function compareRabies(
  findings: Finding[],
  label: string,
  exportRabies: VaccineRow | null,
  earlier: VaccineRow | null,
  departureDate: string | null,
  source = "passport or CVS",
) {
  if (!exportRabies) {
    findings.push(finding({
      severity: "unreadable",
      field: "rabies",
      petLabel: label,
      messageEn: `${label}: rabies vaccination could not be read on the export certificate.`,
      messageEs: `${label}: no se pudo leer la vacuna de la rabia en el certificado de exportación.`,
    }));
    return;
  }
  if (!earlier) {
    findings.push(finding({
      severity: "unreadable",
      field: "rabies",
      petLabel: label,
      earlierSource: source,
      messageEn: `${label}: The latest rabies entry could not be read on the ${source}.`,
      messageEs: `${label}: no se pudo leer la última anotación de rabia en ${source}.`,
    }));
    return;
  }
  compareDateField(findings, label, "rabies date", "fecha de rabia", exportRabies.dateGiven, earlier.dateGiven, true, source);
  compareDateField(findings, label, "rabies valid until", "rabia válida hasta", exportRabies.validUntil, earlier.validUntil, true, source);
  compareBatch(findings, label, exportRabies.batch, earlier.batch, source);
  if (earlier.vaccineName.confidence === "low" && earlier.vaccineName.value && !/rabies|rabia/i.test(earlier.vaccineName.value)) {
    findings.push(finding({
      severity: "check",
      field: "rabies vaccine",
      petLabel: label,
      certificateValue: exportRabies.vaccineName.value,
      earlierValue: earlier.vaccineName.value,
      earlierSource: source,
      messageEn: `${label}: Check this by eye. The rabies vaccine on the ${source} looks like a row mix-up.`,
      messageEs: `${label}: Revíselo a ojo. La vacuna de rabia en ${source} parece de otra fila.`,
      pageId: exportRabies.vaccineName.pageId,
      earlierPageId: earlier.vaccineName.pageId,
    }));
  } else {
    compareProduct(findings, label, "rabies vaccine", "vacuna de rabia", exportRabies.vaccineName, earlier.vaccineName, source);
  }
  compareProduct(findings, label, "rabies manufacturer", "laboratorio de rabia", exportRabies.manufacturer, earlier.manufacturer, source);

  const validUntil = parseDate(exportRabies.validUntil.value);
  if (validUntil && departureDate && compareIso(validUntil, departureDate) < 0) {
    findings.push(finding({
      severity: "problem",
      field: "rabies valid until",
      petLabel: label,
      certificateValue: exportRabies.validUntil.value,
      earlierValue: departureDate,
      earlierSource: "departure date",
      messageEn: `${label}: rabies vaccination is not valid on the departure date.`,
      messageEs: `${label}: la vacuna de la rabia no está vigente en la fecha de salida.`,
    }));
  }
}

function compareRequiredVaccines(findings: Finding[], label: string, pet: PetFields, departureDate: string | null, certificateUnread = false) {
  if (certificateUnread) {
    findings.push(finding({
      severity: "unreadable",
      field: "vaccinations",
      petLabel: label,
      messageEn: `${label}: vaccinations on the export certificate could not be read, so the UAE vaccine list cannot be confirmed.`,
      messageEs: `${label}: no se pudieron leer las vacunas del certificado, así que no se puede confirmar la lista exigida por EAU.`,
    }));
    return;
  }
  const certificateRead = Boolean(
    (pet.microchip.value && confident(pet.microchip.confidence))
    || pet.rabies.length
    || pet.otherVaccines.length
    || (pet.breed.value && confident(pet.breed.confidence)),
  );
  if (!certificateRead) {
    findings.push(finding({
      severity: "unreadable",
      field: "vaccinations",
      petLabel: label,
      messageEn: `${label}: vaccinations on the export certificate could not be read, so the UAE vaccine list cannot be confirmed.`,
      messageEs: `${label}: no se pudieron leer las vacunas del certificado, así que no se puede confirmar la lista exigida por EAU.`,
    }));
    return;
  }
  const species = speciesGroup(pet.species.value);
  const needed = species === "cat" ? UAE_CAT_DISEASES : UAE_DOG_DISEASES;
  const rows = [...pet.otherVaccines, ...pet.rabies];
  for (const disease of needed) {
    const matches = rows.filter((item) => diseaseKey(item.disease) === disease || diseaseKey(item.vaccineName.value) === disease);
    const row = matches.find((item) => item.dateGiven.value && confident(item.dateGiven.confidence)) ?? matches[0];
    if (!row || !row.dateGiven.value || !confident(row.dateGiven.confidence)) {
      findings.push(finding({
        severity: row ? "unreadable" : "problem",
        field: disease,
        petLabel: label,
        messageEn: row
          ? `${label}: ${disease} date on the export certificate could not be read confidently.`
          : `${label}: the export certificate does not show a ${disease} vaccination, which the UAE requires.`,
        messageEs: row
          ? `${label}: no se pudo leer con seguridad la fecha de ${disease} en el certificado.`
          : `${label}: el certificado no muestra la vacuna de ${disease}, exigida por EAU.`,
      }));
      continue;
    }
    const given = parseDate(row.dateGiven.value);
    const until = parseDate(row.validUntil.value);
    if (until && departureDate && compareIso(until, departureDate) < 0) {
      findings.push(finding({
        severity: "problem",
        field: disease,
        petLabel: label,
        certificateValue: row.validUntil.value,
        messageEn: `${label}: ${disease} vaccination is not valid on the departure date.`,
        messageEs: `${label}: la vacuna de ${disease} no está vigente en la fecha de salida.`,
      }));
    }
    if (!given) {
      findings.push(finding({
        severity: "unreadable",
        field: disease,
        petLabel: label,
        certificateValue: row.dateGiven.value,
        messageEn: `${label}: ${disease} date could not be understood.`,
        messageEs: `${label}: no se entendió la fecha de ${disease}.`,
      }));
    }
  }
}

function compareParasites(
  findings: Finding[],
  label: string,
  exportPet: PetFields,
  cvsPet: PetFields | null,
  passportPet: PetFields | null,
  departureDate: string | null,
  compareCvs = true,
) {
  for (const kind of ["internal", "external"] as const) {
    const exportRow = pickParasite(exportPet.parasites, kind);
    const cvsRow = cvsPet ? pickParasite(cvsPet.parasites, kind) : null;
    if (!exportRow?.date.value || !confident(exportRow.date.confidence)) {
      findings.push(finding({
        severity: "unreadable",
        field: `${kind} parasite treatment`,
        petLabel: label,
        messageEn: `${label}: ${kind} parasite treatment on the export certificate could not be read confidently.`,
        messageEs: `${label}: no se pudo leer con seguridad el tratamiento ${kind === "internal" ? "interno" : "externo"} en el certificado.`,
      }));
      continue;
    }
    const exportDate = parseDate(exportRow.date.value);
    if (!exportDate) {
      findings.push(finding({
        severity: "unreadable",
        field: `${kind} parasite treatment`,
        petLabel: label,
        certificateValue: exportRow.date.value,
        messageEn: `${label}: ${kind} parasite date could not be understood.`,
        messageEs: `${label}: no se entendió la fecha del tratamiento antiparasitario.`,
      }));
      continue;
    }
    if (departureDate) {
      const earliest = addDays(departureDate, -14);
      if (compareIso(exportDate, earliest) < 0 || compareIso(exportDate, departureDate) > 0) {
        findings.push(finding({
          severity: "problem",
          field: `${kind} parasite treatment`,
          petLabel: label,
          certificateValue: exportRow.date.value,
          earlierValue: departureDate,
          earlierSource: "departure date",
          messageEn: `${label}: this parasite treatment is outside the 14 days before departure.`,
          messageEs: `${label}: este tratamiento antiparasitario queda fuera de los 14 días anteriores a la salida.`,
        }));
      }
    }
    if (!compareCvs) {
      continue;
    } else if (!cvsRow?.date.value) {
      findings.push(finding({
        severity: "unreadable",
        field: `${kind} parasite treatment`,
        petLabel: label,
        messageEn: `${label}: ${kind} parasite treatment on the CVS could not be read confidently.`,
        messageEs: `${label}: no se pudo leer con seguridad el tratamiento antiparasitario en el CVS.`,
      }));
    } else if (!confident(cvsRow.date.confidence) || cvsRow.date.implausible) {
      const close = exportRow.product.value && cvsRow.product.value && !sameParasiteProduct(exportRow.product.value, cvsRow.product.value);
      findings.push(finding({
        severity: "check",
        field: `${kind} parasite treatment`,
        petLabel: label,
        certificateValue: exportRow.date.value,
        earlierValue: cvsRow.date.value,
        earlierSource: "CVS",
        paperValues: [
          { paper: "Export certificate", value: `${exportRow.product.value ?? "—"} ${exportRow.date.value}` },
          { paper: "CVS", value: `${cvsRow.product.value ?? "—"} ${cvsRow.date.value}` },
        ],
        confirmValues: [...new Set([exportRow.date.value, cvsRow.date.value].filter((value): value is string => Boolean(value)))],
        pictures: [
          exportRow.date.pageId || exportRow.product.pageId ? { pageId: (exportRow.date.pageId ?? exportRow.product.pageId)!, label: "export certificate", field: `${kind} parasite date` } : null,
          cvsRow.date.pageId || cvsRow.product.pageId ? { pageId: (cvsRow.date.pageId ?? cvsRow.product.pageId)!, label: "CVS", field: `${kind} parasite date` } : null,
        ].filter((picture): picture is { pageId: string; label: string; field: string } => Boolean(picture)),
        messageEn: `${label}: Check this by eye. ${cvsRow.date.implausible ? "Likely misread year. " : ""}${close ? "Product names are close. " : ""}Certificate: ${exportRow.product.value ?? "—"} ${exportRow.date.value}. CVS: ${cvsRow.product.value ?? "—"} ${cvsRow.date.value}.`,
        messageEs: `${label}: Revíselo a ojo. ${cvsRow.date.implausible ? "Probable año mal leído. " : ""}${close ? "Los nombres del producto se parecen. " : ""}`,
        pageId: exportRow.date.pageId ?? exportRow.product.pageId,
        earlierPageId: cvsRow.date.pageId ?? cvsRow.product.pageId,
        leftLabel: "export certificate",
        rightLabel: "CVS",
      }));
    } else {
      const cvsDate = parseDate(cvsRow.date.value);
      const dateMisread = Boolean(cvsRow.date.implausible || exportRow.date.implausible);
      if (cvsDate !== exportDate) {
        findings.push(finding({
          severity: dateMisread ? "check" : "problem",
          field: `${kind} parasite date`,
          petLabel: label,
          certificateValue: exportRow.date.value,
          earlierValue: cvsRow.date.value,
          earlierSource: "CVS",
          messageEn: dateMisread
            ? `${label}: Check this by eye. Likely misread year. The ${kind} parasite date on the CVS was read as ${cvsRow.date.value}.`
            : `${label}: Check this by eye. The ${kind} parasite date does not match the CVS.`,
          messageEs: dateMisread
            ? `${label}: Revíselo a ojo. Probable año mal leído.`
            : `${label}: la fecha del tratamiento ${kind === "internal" ? "interno" : "externo"} no coincide con el CVS.`,
          pageId: exportRow.date.pageId,
          earlierPageId: cvsRow.date.pageId,
        }));
      }
      if (exportRow.product.value && cvsRow.product.value && !sameParasiteProduct(exportRow.product.value, cvsRow.product.value)) {
        const left = parasiteProductKey(exportRow.product.value);
        const right = parasiteProductKey(cvsRow.product.value);
        const letterGap = left.brand && right.brand ? levenshtein(left.brand, right.brand) : 99;
        const handwrittenClose = handwritten(cvsRow.product) && letterGap <= 3 && (!left.strength || !right.strength || left.strength === right.strength);
        const closeName = Boolean(left.brand && right.brand && letterGap <= 2 && left.strength === right.strength) || handwrittenClose;
        const makerSame = !exportRow.manufacturer.value || !cvsRow.manufacturer.value || sameText(exportRow.manufacturer.value, cvsRow.manufacturer.value);
        const strengthDiffers = Boolean(left.strength && right.strength && left.strength !== right.strength);
        const severity = dateMisread ? "check" : strengthDiffers ? "check" : closeName && makerSame && (cvsDate === exportDate || dateMisread) ? "warning" : differenceSeverity(exportRow.product, cvsRow.product);
        if (dateMisread) {
          const dateItem = findings.find((item) => item.field === `${kind} parasite date` && item.petLabel === label);
          if (dateItem) {
            dateItem.messageEn = sentence(`${label}: Check this by eye. Likely misread year. The ${kind} parasite date and product on the CVS need a look.`);
            continue;
          }
        }
        findings.push(finding({
          severity,
          field: `${kind} parasite product`,
          petLabel: label,
          certificateValue: exportRow.product.value,
          earlierValue: cvsRow.product.value,
          earlierSource: "CVS",
          messageEn: severity === "warning"
            ? `${label}: Product names are close. The ${kind} parasite product spelling is close but not the same.`
            : severity === "check"
            ? `${label}: Check this by eye. The ${kind} parasite product on the certificate and the CVS do not agree.`
            : `${label}: the ${kind} parasite product does not match the CVS.`,
          messageEs: severity === "warning"
            ? `${label}: el producto antiparasitario está escrito de forma parecida, pero no igual.`
            : severity === "check"
            ? `${label}: Revíselo a ojo. El producto antiparasitario no coincide entre el certificado y el CVS.`
            : `${label}: el producto antiparasitario no coincide con el CVS.`,
          pageId: exportRow.product.pageId,
          earlierPageId: cvsRow.product.pageId,
        }));
      }
    }
  }
  const passportRow = passportPet ? latestParasite(passportPet.parasites) : null;
  const cvsInternal = cvsPet ? pickParasite(cvsPet.parasites, "internal") : null;
  const exportInternal = pickParasite(exportPet.parasites, "internal");
  if (passportRow?.date.value && cvsInternal?.date.value && exportInternal?.date.value) {
    const passportDate = parseDate(passportRow.date.value);
    const cvsDate = parseDate(cvsInternal.date.value);
    const exportDate = parseDate(exportInternal.date.value);
    if (passportDate && cvsDate && exportDate && passportDate !== cvsDate && cvsDate === exportDate) {
      findings.push(finding({
        severity: "warning",
        field: "passport parasite treatment",
        petLabel: label,
        certificateValue: exportInternal.date.value,
        earlierValue: passportRow.date.value,
        earlierSource: "passport",
        messageEn: `${label}: the passport parasite entry was not updated. The CVS and export certificate agree.`,
        messageEs: `${label}: la anotación antiparasitaria del pasaporte no está actualizada. El CVS y el certificado coinciden.`,
      }));
    }
  }
}

function compareParasitesLoose(
  findings: Finding[],
  label: string,
  exportPet: PetFields,
  cvsPet: PetFields | null,
  passportPet: PetFields | null,
) {
  if (!cvsPet) return;
  for (const kind of ["internal", "external"] as const) {
    const exportRow = pickParasite(exportPet.parasites, kind);
    const cvsRow = pickParasite(cvsPet.parasites, kind);
    if (exportRow?.date.value && cvsRow?.date.value && parseDate(exportRow.date.value) !== parseDate(cvsRow.date.value)) {
      findings.push(finding({
        severity: "problem",
        field: `${kind} parasite date`,
        petLabel: label,
        certificateValue: exportRow.date.value,
        earlierValue: cvsRow.date.value,
        earlierSource: "CVS",
        messageEn: `${label}: ${kind} parasite date differs between the certificate and the CVS.`,
        messageEs: `${label}: la fecha del tratamiento antiparasitario no coincide entre el certificado y el CVS.`,
      }));
    }
  }
  void passportPet;
}

function compareExact(
  findings: Finding[],
  en: string,
  es: string,
  exportSeen: Seen,
  earlier: Seen,
  normalize: (value: string | null | undefined) => string | null,
  required: boolean,
) {
  if (!exportSeen.value || !confident(exportSeen.confidence)) {
    if (required) findings.push(unreadableField("Shipment", en, es, exportSeen));
    return;
  }
  if (!earlier.value || !confident(earlier.confidence)) {
    findings.push(finding({
      severity: "unreadable",
      field: en,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: sourceLabel(earlier),
      messageEn: `${en} could not be read confidently on the earlier document.`,
      messageEs: `No se pudo leer con seguridad ${es} en el documento anterior.`,
    }));
    return;
  }
  if (normalize(exportSeen.value) !== normalize(earlier.value)) {
    findings.push(finding({
      severity: "problem",
      field: en,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: sourceLabel(earlier),
      messageEn: `${en} does not match.`,
      messageEs: `${es} no coincide.`,
      pageId: exportSeen.pageId,
      fieldPath: en,
    }));
  }
}

function compareDateField(
  findings: Finding[],
  label: string,
  en: string,
  es: string,
  exportSeen: Seen,
  earlier: Seen | undefined,
  required: boolean,
  source?: string,
) {
  const paper = source || (earlier ? sourceLabel(earlier) : "earlier papers");
  if (sameDate(exportSeen.value, earlier?.value)) return;
  if (!exportSeen.value || !confident(exportSeen.confidence)) {
    if (required) findings.push(unreadableField(label, en, es, exportSeen));
    return;
  }
  const exportDate = parseDate(exportSeen.value);
  if (!exportDate) {
    findings.push(finding({
      severity: "unreadable",
      field: en,
      petLabel: label,
      certificateValue: exportSeen.value,
      messageEn: `${label}: ${en} on the export certificate could not be understood.`,
      messageEs: `${label}: no se entendió ${es} en el certificado.`,
    }));
    return;
  }
  if (!earlier?.value) {
    if (!required) return;
    findings.push(finding({
      severity: "unreadable",
      field: en,
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierSource: paper,
      messageEn: `${label}: ${en} could not be read on the ${paper}.`,
      messageEs: `${label}: no se pudo leer ${es} en ${paper}.`,
    }));
    return;
  }
  if (!accepted(earlier)) {
    const earlierDateLoose = parseDate(earlier.value);
    if (earlierDateLoose && earlierDateLoose === exportDate) {
      findings.push(finding({
        severity: earlier.workedOut ? "warning" : "check",
        field: en,
        petLabel: label,
        certificateValue: exportSeen.value,
        earlierValue: earlier.value,
        earlierSource: paper,
        messageEn: earlier.workedOut
          ? `${label}: ${en} matches. The year was taken from the execution date.`
          : `${label}: Check this by eye. ${en} on the ${paper} was read as ${earlier.value}.`,
        messageEs: earlier.workedOut
          ? `${label}: ${es} coincide. El año se tomó de la fecha de emisión.`
          : `${label}: Revíselo a ojo. ${es} en ${paper} se leyó como ${earlier.value}.`,
        pageId: exportSeen.pageId,
        earlierPageId: earlier.pageId,
      }));
      return;
    }
    findings.push(finding({
      severity: "check",
      field: en,
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: paper,
      messageEn: earlier.implausible
        ? `${label}: Check this by eye. Likely misread year. ${en} on the ${paper} was read as ${earlier.value}.`
        : `${label}: Check this by eye. ${en} on the ${paper} was read as ${earlier.value}.`,
      messageEs: `${label}: Revíselo a ojo. ${es} en ${paper} se leyó como ${earlier.value}.`,
      pageId: exportSeen.pageId,
      earlierPageId: earlier.pageId,
    }));
    return;
  }
  const earlierDate = parseDate(earlier.value);
  if (!earlierDate) {
    findings.push(finding({
      severity: "unreadable",
      field: en,
      petLabel: label,
      earlierValue: earlier.value,
      earlierSource: paper,
      messageEn: `${label}: ${en} on ${paper} could not be understood.`,
      messageEs: `${label}: no se entendió ${es} en ${paper}.`,
    }));
    return;
  }
  if (exportDate !== earlierDate) {
    const severity = differenceSeverity(exportSeen, earlier);
    findings.push(finding({
      severity,
      field: en,
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: paper,
      messageEn: severity === "check"
        ? `${label}: Check this by eye. ${en} on the certificate and the ${paper} do not agree.`
        : `${label}: ${en} does not match the ${paper}.`,
      messageEs: severity === "check"
        ? `${label}: Revíselo a ojo. ${es} no coincide entre el certificado y ${paper}.`
        : `${label}: ${es} no coincide con ${paper}.`,
      pageId: exportSeen.pageId,
      earlierPageId: earlier.pageId,
      fieldPath: en,
    }));
  }
}

function compareBatch(findings: Finding[], label: string, exportSeen: Seen, earlier: Seen, source = "passport or CVS") {
  if (findings.some((item) => item.petLabel === label && item.field === "rabies batch" && /sticker code/.test(item.messageEn))) return;
  if (batchLooksLikeDate(earlier.value) || batchLooksLikeDate(exportSeen.value)) {
    findings.push(finding({
      severity: "check",
      field: "rabies batch",
      petLabel: label,
      certificateValue: batchLooksLikeDate(exportSeen.value) ? null : exportSeen.value,
      earlierValue: batchLooksLikeDate(earlier.value) ? null : earlier.value,
      earlierSource: source,
      messageEn: `${label}: Check this by eye. The rabies batch on the ${source} was read as a date, not as the sticker code.`,
      messageEs: `${label}: Revíselo a ojo. El lote de rabia en ${source} se leyó como una fecha, no como el código de la pegatina.`,
      pageId: exportSeen.pageId,
      earlierPageId: earlier.pageId,
    }));
    return;
  }
  if (normalizeBatch(exportSeen.value) && normalizeBatch(exportSeen.value) === normalizeBatch(earlier.value)) return;
  if (!exportSeen.value) {
    findings.push(unreadableField(label, "rabies batch", "lote de rabia", exportSeen));
    return;
  }
  if (!earlier.value) {
    findings.push(finding({
      severity: "unreadable",
      field: "rabies batch",
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierSource: source,
      messageEn: `${label}: rabies batch could not be read on the ${source}.`,
      messageEs: `${label}: no se pudo leer el lote de rabia en ${source}.`,
    }));
    return;
  }
  if (!accepted(earlier) && normalizeBatch(exportSeen.value) === normalizeBatch(earlier.value)) {
    findings.push(finding({
      severity: "check",
      field: "rabies batch",
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: source,
      messageEn: `${label}: Check this by eye. The rabies batch on the ${source} was read as ${earlier.value}.`,
      messageEs: `${label}: Revíselo a ojo. El lote de rabia en ${source} se leyó como ${earlier.value}.`,
      pageId: exportSeen.pageId,
      earlierPageId: earlier.pageId,
      leftLabel: "export certificate",
      rightLabel: source,
    }));
    return;
  }
  if (!accepted(earlier)) {
    findings.push(finding({
      severity: "check",
      field: "rabies batch",
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: source,
      messageEn: `${label}: Check this by eye. The rabies batch on the certificate and the ${source} do not agree.`,
      messageEs: `${label}: Revíselo a ojo. El lote de rabia no coincide entre el certificado y ${source}.`,
      pageId: exportSeen.pageId,
      earlierPageId: earlier.pageId,
    }));
    return;
  }
  if (normalizeBatch(exportSeen.value) !== normalizeBatch(earlier.value)) {
    const severity = handwritten(earlier) || earlier.confidence !== "high" || earlier.agreed === false ? "check" : "problem";
    findings.push(finding({
      severity,
      field: "rabies batch",
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: source,
      messageEn: severity === "check"
        ? `${label}: Check this by eye. The rabies batch on the certificate and the ${source} do not agree.`
        : `${label}: the rabies batch does not match the ${source}.`,
      messageEs: severity === "check"
        ? `${label}: Revíselo a ojo. El lote de rabia no coincide entre el certificado y ${source}.`
        : `${label}: el lote de rabia no coincide con ${source}.`,
      pageId: exportSeen.pageId,
      earlierPageId: earlier.pageId,
      documentId: exportSeen.documentId,
      earlierDocumentId: earlier.documentId,
      fieldPath: "pets.0.rabies.0.batch",
      earlierFieldPath: "pets.0.rabies.0.batch",
      leftLabel: "export certificate",
      rightLabel: source,
    }));
  }
}

function compareProduct(
  findings: Finding[],
  label: string,
  en: string,
  es: string,
  exportSeen: Seen,
  earlier: Seen,
  source = "earlier papers",
) {
  const same = sameText(exportSeen.value, earlier.value);
  if (same) return;
  if (same && accepted(exportSeen) && accepted(earlier)) return;
  if (same) {
    findings.push(finding({
      severity: "check",
      field: en,
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: source,
      messageEn: `${label}: Check this by eye. ${en} on the ${source} was read as ${earlier.value}.`,
      messageEs: `${label}: Revíselo a ojo. ${es} en ${source} se leyó como ${earlier.value}.`,
      pageId: exportSeen.pageId,
      earlierPageId: earlier.pageId,
    }));
    return;
  }
  if (!exportSeen.value || !accepted(exportSeen) || !earlier.value || !accepted(earlier)) {
    findings.push(finding({
      severity: "unreadable",
      field: en,
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: source,
      messageEn: `${label}: ${en} could not be read confidently on both the certificate and the ${source}.`,
      messageEs: `${label}: no se pudo leer con seguridad ${es} en el certificado y en ${source}.`,
    }));
    return;
  }
  const severity = differenceSeverity(exportSeen, earlier);
  findings.push(finding({
    severity,
    field: en,
    petLabel: label,
    certificateValue: exportSeen.value,
    earlierValue: earlier.value,
    earlierSource: source,
    messageEn: severity === "check"
      ? `${label}: Check this by eye. ${en} on the certificate and the ${source} do not agree.`
      : `${label}: ${en} does not match the ${source}.`,
    messageEs: severity === "check"
      ? `${label}: Revíselo a ojo. ${es} no coincide entre el certificado y ${source}.`
      : `${label}: ${es} no coincide con ${source}.`,
    pageId: exportSeen.pageId,
    earlierPageId: earlier.pageId,
  }));
}

function compareAirport(
  findings: Finding[],
  en: string,
  es: string,
  exportSeen: Seen,
  earlier: Seen,
  required = true,
) {
  if (!exportSeen.value || !confident(exportSeen.confidence) || !earlier.value || !confident(earlier.confidence)) {
    if (required) {
      findings.push(finding({
        severity: "unreadable",
        field: en,
        certificateValue: exportSeen.value,
        earlierValue: earlier.value,
        earlierSource: sourceLabel(earlier),
        messageEn: `${en} could not be read confidently.`,
        messageEs: `No se pudo leer con seguridad ${es}.`,
      }));
    }
    return;
  }
  const a = airportCode(exportSeen.value);
  const b = airportCode(earlier.value);
  if (a && b && a !== b) {
    findings.push(finding({
      severity: required ? "problem" : "warning",
      field: en,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: sourceLabel(earlier),
      messageEn: `${en} does not match.`,
      messageEs: `${es} no coincide.`,
    }));
  }
}

function compareOwners(findings: Finding[], exportSeen: Seen, sources: { seen: Seen; source: string }[]) {
  if (!sources.length) return;
  const exportName = ownerNames(exportSeen.value ?? "").join(" | ") || ownerNameOnly(exportSeen.value ?? "");
  const notes: string[] = [];
  let severity: Finding["severity"] | null = null;
  for (const source of sources) {
    const earlierName = ownerNames(source.seen.value ?? "").join(" | ") || ownerNameOnly(source.seen.value ?? "");
    const relation = ownerRelation(exportSeen.value ?? "", source.seen.value ?? "");
    if (relation === "same" || relation === "contained") continue;
    if (relation === "close") {
      notes.push(`${paperLabel(source.source)}: ${earlierName}`);
      severity = "warning";
      continue;
    }
    notes.push(`${paperLabel(source.source)}: ${earlierName}`);
    severity = "warning";
  }
  if (!severity) return;
  const passportDifferent = sources.some((item) => item.source === "passport" && ownerRelation(exportSeen.value ?? "", item.seen.value ?? "") === "different");
  findings.push(finding({
    severity: "warning",
    field: "owner",
    certificateValue: exportName,
    earlierValue: notes.join("; "),
    earlierSource: sources.filter((item) => {
      const relation = ownerRelation(exportSeen.value ?? "", item.seen.value ?? "");
      return relation !== "same" && relation !== "contained";
    }).map((item) => item.source).join(", "),
    pageId: exportSeen.pageId,
    earlierPageId: sources.find((item) => item.seen.pageId)?.seen.pageId,
    pictures: [
      exportSeen.pageId ? { pageId: exportSeen.pageId, label: "export certificate", field: "owner" } : null,
      ...sources.filter((item) => item.seen.pageId).map((item) => ({ pageId: item.seen.pageId!, label: item.source, field: "owner" })),
    ].filter((picture): picture is { pageId: string; label: string; field: string } => Boolean(picture)),
    messageEn: passportDifferent
      ? `The passport owner is completely different. The passport can name a previous owner. Certificate: ${exportName}. ${notes.join(". ")}.`
      : severity === "warning"
      ? `The owner names are close but not written the same. Certificate: ${exportName}. ${notes.join(". ")}.`
      : `The owner names are written differently. Certificate: ${exportName}. ${notes.join(". ")}.`,
    messageEs: severity === "warning"
      ? `Los nombres del propietario se parecen, pero no están escritos igual.`
      : `Revíselo a ojo. Los nombres del propietario no coinciden.`,
  }));
}

function ownerRelation(left: string, right: string): "same" | "contained" | "close" | "different" {
  const a = nameTokens(left);
  const b = nameTokens(right);
  if (!a.length || !b.length) return "different";
  if (a.join(" ") === b.join(" ")) return "same";
  const aSet = new Set(a);
  const bSet = new Set(b);
  if (a.every((token) => bSet.has(token)) || b.every((token) => aSet.has(token))) return "contained";
  if (!namesClearlyDiffer(left, right) || similarText(a.join(" "), b.join(" "))) return "close";
  return "different";
}

function pageList(pages: number[]): string {
  const unique = [...new Set(pages)].sort((a, b) => a - b);
  if (unique.length === 1) return `Page ${unique[0]}`;
  if (unique.length === 2) return `Pages ${unique[0]} and ${unique[1]}`;
  return `Pages ${unique.slice(0, -1).join(", ")} and ${unique[unique.length - 1]}`;
}

function looksLikePerson(value: string): boolean {
  const text = value.toLowerCase();
  if (/\b(llc|ltd|limited|company|co\.|cargo|logistics|freight|shipping|agent|trading|llc)\b/.test(text)) return false;
  const tokens = nameTokens(value);
  return tokens.length >= 2 && tokens.length <= 4;
}

function noteAwbConsignee(findings: Finding[], exportSeen: Seen, consignee: Seen) {
  if (!exportSeen.value || !consignee.value) return;
  if (!looksLikePerson(consignee.value)) return;
  if (ownerRelation(exportSeen.value, consignee.value) !== "different") return;
  findings.push(finding({
    severity: "warning",
    field: "owner",
    certificateValue: ownerNameOnly(exportSeen.value),
    earlierValue: ownerNameOnly(consignee.value),
    earlierSource: "air waybill",
    messageEn: `The air waybill consignee looks like a different person. Certificate: ${ownerNameOnly(exportSeen.value)}. Air waybill: ${ownerNameOnly(consignee.value)}.`,
    messageEs: `El destinatario del conocimiento aéreo parece otra persona.`,
  }));
}

function latestRabies(pets: PetFields[]): VaccineRow | null {
  const current = currentRabies(pets);
  return current.unread ? null : current.row;
}

export function currentRabies(pets: PetFields[]): { row: VaccineRow | null; unread: boolean } {
  const rows = pets.flatMap((pet) => pet.rabies).filter((row) => row.dateGiven.value || row.dateGiven.raw || row.batch.value || row.batch.raw);
  while (rows.length > 1) {
    const last = rows[rows.length - 1];
    const unreadExtra = (!last.dateGiven.value || last.dateGiven.confidence === "unreadable") && (!last.batch.value || last.batch.confidence === "unreadable");
    const earlierConfident = rows.slice(0, -1).some((row) => parseDate(row.dateGiven.value) && row.dateGiven.confidence !== "unreadable");
    if (unreadExtra && earlierConfident) rows.pop();
    else break;
  }
  if (rows.length === 0) return { row: null, unread: false };
  const last = rows[rows.length - 1];
  if (!parseDate(last.dateGiven.value) || last.dateGiven.confidence === "unreadable") return { row: null, unread: true };
  const dated = rows
    .map((row) => ({ row, date: parseDate(row.dateGiven.value) }))
    .filter((item) => item.date && item.row.dateGiven.confidence !== "unreadable");
  if (dated.length === 0) return { row: null, unread: true };
  dated.sort((a, b) => compareIso(a.date!, b.date!) || rabiesScore(a.row) - rabiesScore(b.row));
  const newestDate = dated[dated.length - 1].date;
  const sameDate = dated.filter((item) => item.date === newestDate);
  sameDate.sort((a, b) => rabiesScore(b.row) - rabiesScore(a.row));
  return { row: sameDate[0].row, unread: false };
}

function rabiesScore(row: VaccineRow): number {
  return [row.batch.value, row.vaccineName.value, row.manufacturer.value, row.validUntil.value].filter(Boolean).length;
}

function accepted(seenValue: Seen | undefined): boolean {
  if (!seenValue?.value) return false;
  if (seenValue.documentRole === "passport") {
    return seenValue.confidence === "high" && seenValue.agreed !== false;
  }
  return confident(seenValue.confidence) || seenValue.agreed === true;
}

function pickParasite(rows: ParasiteRow[], kind: "internal" | "external"): ParasiteRow | null {
  const matched = rows.filter((row) => row.kind === kind);
  const named = matched.filter((row) => row.manufacturer.value || row.product.confidence === "high" || row.product.confidence === "medium");
  const pool = named.length ? named : matched;
  if (pool.length) return pool[pool.length - 1];
  return null;
}

function latestParasite(rows: ParasiteRow[]): ParasiteRow | null {
  const dated = rows
    .map((row) => ({ row, date: parseDate(row.date.value) }))
    .filter((item) => item.date);
  if (!dated.length) return rows[0] ?? null;
  dated.sort((a, b) => compareIso(a.date!, b.date!));
  return dated[dated.length - 1].row;
}

function diseaseKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = fold(value);
  if (text.includes("distemper") || text.includes("moquillo") || text.includes("cdv")) return "distemper";
  if (text.includes("parvo")) return "parvovirus";
  if (text.includes("hepatitis") || text.includes("rubarth")) return "hepatitis";
  if (text.includes("lepto")) return "leptospirosis";
  if (text.includes("panleuk") || text.includes("panleuc")) return "panleukopenia";
  if (text.includes("rhino") || text.includes("rino")) return "rhinotracheitis";
  if (text.includes("calici")) return "calicivirus";
  if (text.includes("rabies") || text.includes("rabia")) return "rabies";
  return text;
}

function currentDocs(docs: DocExtraction[], role: DocRole): DocExtraction[] {
  return docs.filter((doc) => doc.role === role && !doc.historical);
}

function requireDoc(
  findings: Finding[],
  docs: DocExtraction[],
  field: string,
  role: string,
  en: string,
  es: string,
  uploaded?: { role: string; read: boolean; filename?: string }[],
) {
  if (docs.length === 0) {
    const waiting = uploaded?.filter((doc) => doc.role === role && !doc.read) ?? [];
    if (waiting.length) {
      for (const doc of waiting) {
        findings.push(finding({
          severity: "unreadable",
          field: role,
          messageEn: `${doc.filename || en}: some pages still need to be read.`,
          messageEs: `${doc.filename || es}: aún faltan páginas por leer.`,
        }));
      }
      return;
    }
    findings.push(finding({
      severity: "missing",
      field,
      messageEn: `The ${en} is missing.`,
      messageEs: `Falta el ${es}.`,
    }));
  }
}

function collectEarlierPets(
  passportDoc: DocExtraction | null,
  cvsDoc: DocExtraction | null,
  permitDoc: DocExtraction | null,
): SourcePet[] {
  const out: SourcePet[] = [];
  for (const doc of [passportDoc, cvsDoc, permitDoc]) {
    if (!doc) continue;
    for (const pet of doc.pets) out.push({ pet, doc });
  }
  return out;
}

function matchPet(exportPet: PetFields, earlier: SourcePet[], used: Set<number>): SourcePet | null {
  const chip = normalizeChip(exportPet.microchip.value);
  if (chip) {
    const index = earlier.findIndex((item, i) => !used.has(i) && normalizeChip(item.pet.microchip.value) === chip);
    if (index >= 0) {
      used.add(index);
      return earlier[index];
    }
  }
  const name = exportPet.name.value ? fold(exportPet.name.value) : "";
  if (name) {
    const index = earlier.findIndex((item, i) => !used.has(i) && item.pet.name.value && fold(item.pet.name.value) === name);
    if (index >= 0) {
      used.add(index);
      return earlier[index];
    }
  }
  const index = earlier.findIndex((_, i) => !used.has(i));
  if (index >= 0 && earlier.length === 1) {
    used.add(index);
    return earlier[index];
  }
  return null;
}

function findPet(doc: DocExtraction, exportPet: PetFields): PetFields | null {
  const chip = normalizeChip(exportPet.microchip.value);
  if (chip) {
    const found = doc.pets.find((pet) => normalizeChip(pet.microchip.value) === chip);
    if (found) return found;
  }
  if (doc.pets.length === 1) return doc.pets[0];
  return null;
}

export function mergeDocs(docs: DocExtraction[], role: DocRole): DocExtraction {
  const base = docs[0];
  const merged: DocExtraction = {
    ...base,
    role,
    pets: [],
    unreadablePages: docs.flatMap((doc) => doc.unreadablePages),
    notes: docs.flatMap((doc) => doc.notes),
  };
  const fields: (keyof DocExtraction)[] = [
    "certificateNumber", "awbNumber", "departureDate", "arrivalDate", "departureAirport",
    "destinationAirport", "destinationCountry", "consignee", "consignor", "owner",
    "permitNumber", "permitValidFrom", "permitValidUntil", "permitPort",
  ];
  for (const field of fields) {
    const values = docs.map((doc) => doc[field]).filter((item): item is Seen => Boolean(item && typeof item === "object" && "confidence" in item));
    (merged[field] as Seen) = bestSeen(values) ?? base[field] as Seen;
  }
  const collected: PetFields[] = [];
  for (const doc of docs) {
    for (const pet of doc.pets) collected.push(clonePet(pet));
  }
  merged.pets = mergeAnimalPages(collected, role === "other", role);
  merged.chipSightings = docs.flatMap((doc) => doc.chipSightings?.length
    ? doc.chipSightings
    : doc.pets.flatMap((pet) => pet.microchip.value ? [{ value: pet.microchip.value, page: pet.microchip.page, pageId: pet.microchip.pageId, confidence: pet.microchip.confidence, agreed: pet.microchip.agreed }] : []));
  merged.historical = docs.every((doc) => doc.historical);
  return merged;
}

function mergePet(target: PetFields, extra: PetFields) {
  const keys: (keyof PetFields)[] = ["name", "microchip", "species", "breed", "sex", "dateOfBirth", "colour"];
  for (const key of keys) {
    const chosen = bestSeen([target[key] as Seen, extra[key] as Seen]);
    if (chosen) (target[key] as Seen) = chosen;
  }
  target.rabies = dedupeVaccines([...target.rabies, ...extra.rabies]);
  target.otherVaccines = dedupeVaccines([...target.otherVaccines, ...extra.otherVaccines]);
  target.parasites = [...target.parasites, ...extra.parasites];
}

function dedupeVaccines(rows: VaccineRow[]): VaccineRow[] {
  const out: VaccineRow[] = [];
  for (const row of rows) {
    const key = `${diseaseKey(row.disease) ?? ""}|${parseDate(row.dateGiven.value) ?? row.dateGiven.value ?? ""}|${normalizeBatch(row.batch.value) ?? ""}`;
    if (!out.some((item) => `${diseaseKey(item.disease) ?? ""}|${parseDate(item.dateGiven.value) ?? item.dateGiven.value ?? ""}|${normalizeBatch(item.batch.value) ?? ""}` === key)) {
      out.push(row);
    }
  }
  return out;
}

function bestSeen(values: Seen[]): Seen | null {
  const rank: Record<Confidence, number> = { high: 3, medium: 2, low: 1, unreadable: 0 };
  const usable = values.filter((item) => item?.value);
  if (!usable.length) return values[0] ?? null;
  usable.sort((a, b) => rank[b.confidence] - rank[a.confidence]);
  return usable[0];
}

function clonePet(pet: PetFields): PetFields {
  return {
    ...pet,
    rabies: [...pet.rabies],
    otherVaccines: [...pet.otherVaccines],
    parasites: [...pet.parasites],
  };
}

function blankPet(): PetFields {
  const blank = (): Seen => ({ value: null, confidence: "unreadable" });
  return {
    name: blank(),
    microchip: blank(),
    species: blank(),
    breed: blank(),
    sex: blank(),
    dateOfBirth: blank(),
    colour: blank(),
    rabies: [],
    otherVaccines: [],
    parasites: [],
  };
}

function petLabel(pet: PetFields, index: number): string {
  return pet.name.value || (pet.microchip.value ? `Chip ${pet.microchip.value}` : `Pet ${index + 1}`);
}

function firstDate(...values: (Seen | undefined)[]): string | null {
  for (const value of values) {
    const parsed = parseDate(value?.value);
    if (parsed && confident(value?.confidence)) return parsed;
  }
  return null;
}

function sourceLabel(seen: Seen): string {
  if (seen.documentRole === "passport") return "passport";
  if (seen.documentRole === "cvs") return "CVS";
  if (seen.documentRole === "awb") return "air waybill";
  if (seen.documentRole === "permit") return "import permit";
  if (seen.documentRole === "export_certificate") return "export certificate";
  if (seen.documentRole === "anexo_c") return "Anexo C";
  return seen.filename || "earlier document";
}

function labelRole(role: string): string {
  if (role === "passport") return "Pet passport";
  if (role === "cvs") return "CVS";
  if (role === "awb") return "Air waybill";
  if (role === "permit") return "Import permit";
  if (role === "export_certificate") return "Export certificate";
  if (role === "anexo_c") return "Anexo C";
  return "Other document";
}

function labelRoleEs(role: string): string {
  if (role === "passport") return "pasaporte";
  if (role === "cvs") return "CVS";
  if (role === "awb") return "conocimiento aéreo";
  if (role === "permit") return "permiso de importación";
  if (role === "export_certificate") return "certificado de exportación";
  if (role === "anexo_c") return "Anexo C";
  return "otro documento";
}

function unreadableField(label: string, en: string, es: string, seenValue: Seen): Finding {
  return finding({
    severity: "unreadable",
    field: en,
    petLabel: label,
    certificateValue: seenValue.value,
    messageEn: `${label}: ${en} could not be read confidently.`,
    messageEs: `${label}: no se pudo leer con seguridad ${es}.`,
    pageId: seenValue.pageId,
    documentId: seenValue.documentId,
    fieldPath: en,
  });
}

function mismatch(label: string, field: string, exportSeen: Seen, earlier: Seen, problem: boolean): Finding {
  const severity = !problem ? "warning" : differenceSeverity(exportSeen, earlier);
  return finding({
    severity,
    field,
    petLabel: label,
    certificateValue: exportSeen.value,
    earlierValue: earlier.value,
    earlierSource: sourceLabel(earlier),
    messageEn: severity === "check"
      ? `${label}: Check this by eye. ${field} on the certificate and the ${sourceLabel(earlier)} do not agree.`
      : `${label}: ${field} does not match.`,
    messageEs: severity === "check"
      ? `${label}: Revíselo a ojo. ${field} no coincide.`
      : `${label}: ${field} no coincide.`,
    pageId: exportSeen.pageId,
    earlierPageId: earlier.pageId,
    fieldPath: field,
  });
}

function missingValue(findings: Finding[], en: string, es: string, exportSeen: Seen, source: string) {
  findings.push(finding({
    severity: "unreadable",
    field: en,
    certificateValue: exportSeen.value,
    earlierSource: source,
    messageEn: `${en} could not be checked because the ${source} is missing or unreadable.`,
    messageEs: `No se pudo comprobar ${es} porque falta o no se lee ${source}.`,
  }));
}

function paperLabel(source: string): string {
  if (source === "passport") return "Passport";
  if (source === "import permit") return "Import permit";
  if (source === "export certificate") return "Export certificate";
  if (source === "awb" || source === "air waybill") return "Air waybill";
  if (source === "permit") return "Import permit";
  return source;
}

function sameParasiteProduct(left: string, right: string): boolean {
  const a = parasiteProductKey(left);
  const b = parasiteProductKey(right);
  return Boolean(a.brand && a.brand === b.brand && a.strength === b.strength);
}

function sentence(value: string): string {
  return renderMessage(value);
}

function finding(partial: Partial<Finding> & Pick<Finding, "severity" | "field" | "messageEn" | "messageEs">): Finding {
  return {
    id: `${partial.severity}-${partial.field}-${partial.petLabel ?? ""}-${partial.certificateValue ?? ""}-${partial.earlierValue ?? ""}-${findingsCount++}`,
    petLabel: partial.petLabel ?? "",
    certificateValue: partial.certificateValue ?? null,
    earlierValue: partial.earlierValue ?? null,
    earlierSource: partial.earlierSource ?? null,
    pageId: partial.pageId,
    documentId: partial.documentId,
    fieldPath: partial.fieldPath,
    ...partial,
    messageEn: sentence(partial.messageEn),
    messageEs: sentence(partial.messageEs),
  };
}

let findingsCount = 0;

function groupProblems(findings: Finding[]): Finding[] {
  return findings;
}

function paperNames(source: string | null | undefined): string[] {
  return (source ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part && part !== "export certificate");
}

function groupSuspectValues(findings: Finding[]): Finding[] {
  const out: Finding[] = [];
  const seen = new Map<string, number>();
  for (const item of findings) {
    if (item.field !== "microchip" || (item.severity !== "check" && item.severity !== "problem")) {
      out.push(item);
      continue;
    }
    const key = item.petLabel || "chip";
    const index = seen.get(key);
    if (index == null) {
      seen.set(key, out.length);
      out.push(item);
      continue;
    }
    const current = out[index];
    const papers = new Map<string, string>();
    for (const findingItem of [current, item]) {
      if (findingItem.earlierSource?.includes(",")) {
        const paperNames = findingItem.earlierSource.split(",").map((part) => part.trim()).filter(Boolean);
        const values = (findingItem.earlierValue ?? "").split(";").map((part) => part.trim());
        paperNames.forEach((paper, paperIndex) => {
          const raw = values[paperIndex] ?? values[0] ?? "—";
          const value = raw.includes(":") ? raw.split(":").slice(1).join(":").trim() : raw;
          if (paper && value) papers.set(paper, value);
        });
        continue;
      }
      if (findingItem.leftLabel && findingItem.leftLabel !== "export certificate") papers.set(findingItem.leftLabel, findingItem.certificateValue ?? "—");
      if (findingItem.rightLabel) papers.set(findingItem.rightLabel, findingItem.earlierValue ?? "—");
      if (!findingItem.leftLabel && findingItem.earlierSource && !findingItem.earlierSource.includes(",")) {
        papers.set(findingItem.earlierSource, findingItem.earlierValue ?? "—");
      }
    }
    const certificate = current.certificateValue ?? item.certificateValue ?? "";
    const differing = [...papers.entries()].filter(([, value]) => normalizeChip(value) !== normalizeChip(certificate));
    const listed = differing.map(([paper, value]) => `${paper}: ${value}`);
    const diffs = differing.length === 1 ? digitDiffs(certificate, differing[0][1]) : 0;
    const printedDiff = differing.some(([paper]) => paper !== "CVS" && paper !== "cvs");
    const severity = !printedDiff ? "check" : "problem";
    out[index] = {
      ...current,
      severity,
      earlierSource: differing.map(([paper]) => paper).join(", "),
      earlierValue: differing.map(([, value]) => value).join("; "),
      rightLabel: differing.length === 1 ? differing[0][0] : current.rightLabel,
      certificateValue: certificate,
      messageEn: sentence(severity === "check"
        ? diffs > 0 && diffs <= 2 && /cvs/i.test(differing[0][0])
          ? `${item.petLabel}: Check this by eye. The ${differing[0][0]} handwriting reads ${digitWord(diffs)} differently.`
          : `${item.petLabel}: Check this by eye. The microchip is not the same on every paper. Certificate: ${certificate || "—"}. ${listed.join(". ")}.`
        : `${item.petLabel}: The microchip does not match. Certificate: ${certificate || "—"}. ${listed.join(". ")}.`),
      messageEs: sentence(severity === "check"
        ? `${item.petLabel}: Revíselo a ojo. El microchip no coincide en todos los papeles.`
        : `${item.petLabel}: El microchip no coincide.`),
    };
  }
  return out;
}

function prepareDocuments(documents: DocExtraction[]): DocExtraction[] {
  const departure = documents.map((doc) => parseDate(doc.departureDate.value)).find(Boolean) ?? null;
  const prepared = documents.map((doc) => structuredClone(doc));
  for (const doc of prepared) {
    for (const pet of doc.pets) {
      markPaper(pet, doc.role === "cvs");
      pet.parasites = mergeSplitParasites(pet.parasites);
      for (const row of pet.rabies) {
        const name = row.vaccineName.value ?? "";
        if (name && !/rabies|rabia/i.test(name) && /\b(dhppi|dhpp|dapp|distemper|parvo|l4|leptospira)\b/i.test(name)) {
          row.vaccineName = { ...row.vaccineName, confidence: "low" };
        }
      }
    }
  }
  expandDocumentDates(prepared);
  flagImplausibleDates(prepared, departure);
  clearFarDates(prepared, departure);
  for (const doc of prepared) {
    if (doc.role === "export_certificate") continue;
    for (const pet of doc.pets) flagSharedBatches([...pet.rabies, ...pet.otherVaccines]);
  }
  return prepared;
}

function markPaper(pet: PetFields, handwrittenPaper: boolean) {
  const mark = (seenValue: Seen) => {
    if (handwrittenPaper) seenValue.handwritten = true;
  };
  for (const key of ["name", "microchip", "species", "breed", "sex", "dateOfBirth", "colour"] as const) mark(pet[key]);
  for (const row of [...pet.rabies, ...pet.otherVaccines]) {
    mark(row.dateGiven);
    mark(row.validUntil);
    mark(row.vaccineName);
    mark(row.manufacturer);
    mark(row.batch);
  }
  for (const row of pet.parasites) {
    mark(row.date);
    mark(row.product);
    mark(row.manufacturer);
  }
}

function flagSharedBatches(rows: VaccineRow[]) {
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const left = normalizeBatch(rows[i].batch.value);
      const right = normalizeBatch(rows[j].batch.value);
      if (!left || left !== right) continue;
      const differentDate = parseDate(rows[i].dateGiven.value) && parseDate(rows[j].dateGiven.value) && parseDate(rows[i].dateGiven.value) !== parseDate(rows[j].dateGiven.value);
      const differentVaccine = (rows[i].vaccineName.value ?? "") !== (rows[j].vaccineName.value ?? "") && Boolean(rows[i].vaccineName.value && rows[j].vaccineName.value);
      if (!differentDate && !differentVaccine) continue;
      rows[i].batch = { ...rows[i].batch, confidence: "low" };
      rows[j].batch = { ...rows[j].batch, confidence: "low" };
    }
  }
}

function mergeSplitParasites(rows: ParasiteRow[]): ParasiteRow[] {
  const out: ParasiteRow[] = [];
  for (const row of rows) {
    const brand = parasiteProductKey(row.product.value ?? "").brand;
    const ingredientOnly = !row.date.value && Boolean(row.product.value) && !row.manufacturer.value;
    const repeat = /administrado|administered/i.test(row.product.value ?? "");
    const existing = out.find((item) => {
      const itemBrand = parasiteProductKey(item.product.value ?? "").brand;
      if (brand && itemBrand && (brand === itemBrand || brand.includes(itemBrand) || itemBrand.includes(brand))) return true;
      if ((ingredientOnly || repeat) && item.kind === row.kind) return true;
      return item.kind === row.kind && Boolean(parseDate(item.date.value) && parseDate(item.date.value) === parseDate(row.date.value) && brand && itemBrand && brand === itemBrand);
    });
    if (!existing) {
      out.push({ ...row });
      continue;
    }
    if (!existing.date.value && row.date.value) existing.date = row.date;
    if (!existing.manufacturer.value && row.manufacturer.value) existing.manufacturer = row.manufacturer;
    if (row.product.value && existing.product.value && !existing.product.value.toLowerCase().includes(row.product.value.toLowerCase()) && !repeat) {
      existing.product = { ...existing.product, value: `${existing.product.value}; ${row.product.value}` };
    } else if (!existing.product.value && row.product.value && !repeat) {
      existing.product = row.product;
    }
    if (existing.date.confidence !== "high" && row.date.confidence === "high") existing.date = { ...existing.date, confidence: "high" };
  }
  return out;
}

function dayMonth(value: string | null | undefined): string | null {
  const iso = parseDate(value);
  return iso ? iso.slice(5) : null;
}

function yearsApart(left: string, right: string): number {
  return Math.abs(Number(left.slice(0, 4)) - Number(right.slice(0, 4)));
}

function flagSeenDate(seenValue: Seen, anchors: string[], peers: Seen[], departure: string | null) {
  const iso = parseDate(seenValue.value);
  if (!iso) return;
  const peerMatch = peers.some((peer) => {
    const other = parseDate(peer.value);
    return Boolean(other && dayMonth(peer.value) === dayMonth(seenValue.value) && yearsApart(iso, other) >= 5 && (!departure || yearsApart(other, departure) < 5));
  });
  void anchors;
  if (peerMatch) {
    seenValue.confidence = "low";
    seenValue.implausible = true;
  }
}

function expandSeenDate(seenValue: Seen) {
  if (!seenValue.value) return;
  const accepted = acceptDate(seenValue.value);
  if (!accepted.unread && accepted.value) seenValue.value = accepted.value;
}

function expandDocumentDates(documents: DocExtraction[]) {
  for (const doc of documents) {
    expandSeenDate(doc.departureDate);
    expandSeenDate(doc.arrivalDate);
    expandSeenDate(doc.permitValidFrom);
    expandSeenDate(doc.permitValidUntil);
    for (const pet of doc.pets) {
      expandSeenDate(pet.dateOfBirth);
      for (const row of [...pet.rabies, ...pet.otherVaccines]) {
        expandSeenDate(row.dateGiven);
        expandSeenDate(row.validUntil);
      }
      for (const row of pet.parasites) expandSeenDate(row.date);
    }
  }
}

function clearFarDates(documents: DocExtraction[], departure: string | null) {
  if (!departure) return;
  const departureYear = Number(departure.slice(0, 4));
  if (!departureYear) return;
  const clear = (seenValue: Seen) => {
    const iso = parseDate(seenValue.value);
    if (!iso) return;
    const year = Number(iso.slice(0, 4));
    if (year >= departureYear - 3 && year <= departureYear + 2) return;
    seenValue.value = null;
    seenValue.confidence = "unreadable";
    seenValue.implausible = true;
  };
  for (const doc of documents) {
    for (const pet of doc.pets) {
      for (const row of [...pet.rabies, ...pet.otherVaccines]) {
        clear(row.dateGiven);
        clear(row.validUntil);
      }
      for (const row of pet.parasites) clear(row.date);
    }
  }
}

function flagImplausibleDates(documents: DocExtraction[], departure: string | null) {
  const preExport = documents.filter((doc) => doc.role === "passport" || doc.role === "cvs");
  const anchors = [departure, ...documents.map((doc) => parseDate(doc.departureDate.value))].filter((value): value is string => Boolean(value));
  const allDates = (pick: (doc: DocExtraction) => Seen[]) => documents.flatMap(pick);
  for (const doc of preExport) {
    for (const pet of doc.pets) {
      const peers = (select: (other: PetFields) => Seen[]) => documents.filter((other) => other !== doc).flatMap((other) => other.pets.flatMap(select));
      for (const row of [...pet.rabies, ...pet.otherVaccines]) {
        flagSeenDate(row.dateGiven, anchors, peers((item) => [...item.rabies, ...item.otherVaccines].map((entry) => entry.dateGiven)), departure);
        flagSeenDate(row.validUntil, anchors, peers((item) => [...item.rabies, ...item.otherVaccines].map((entry) => entry.validUntil)), departure);
        void departure;
      }
      for (const row of pet.parasites) {
        flagSeenDate(row.date, anchors, peers((item) => item.parasites.map((entry) => entry.date)), departure);
      }
      void allDates;
    }
  }
}

function groupFieldFindings(findings: Finding[]): Finding[] {
  const fields = new Set(["rabies batch", "rabies date", "rabies valid until", "microchip"]);
  const out: Finding[] = [];
  const seen = new Map<string, number>();
  for (const item of findings) {
    if (!fields.has(item.field) || (item.severity !== "check" && item.severity !== "problem" && item.severity !== "warning")) {
      out.push(item);
      continue;
    }
    const key = `${item.petLabel}|${item.field}`;
    const index = seen.get(key);
    if (index == null) {
      seen.set(key, out.length);
      out.push(withPictures(item));
      continue;
    }
    const current = out[index];
    const papers = new Map<string, string>();
    const remember = (findingItem: Finding) => {
      if (findingItem.certificateValue) papers.set("export certificate", findingItem.certificateValue);
      const source = findingItem.rightLabel || findingItem.earlierSource;
      if (!source || !findingItem.earlierValue) return;
      if (source.includes(",") || source.includes(" and ")) {
        const names = source.split(/,| and /).map((part) => part.trim()).filter(Boolean);
        const values = findingItem.earlierValue.split(";").map((part) => part.trim());
        names.forEach((name, nameIndex) => papers.set(canonicalPaper(name), values[nameIndex] ?? findingItem.earlierValue ?? "—"));
        return;
      }
      papers.set(canonicalPaper(source), findingItem.earlierValue);
    };
    remember(current);
    remember(item);
    const pictures = [...(current.pictures ?? []), ...(item.pictures ?? []), ...pictureList(current), ...pictureList(item)];
    const uniquePictures = pictures.filter((picture, pictureIndex) => pictures.findIndex((other) => other.pageId === picture.pageId && other.label === picture.label) === pictureIndex);
    const certificate = papers.get("export certificate") ?? current.certificateValue ?? "";
    const earlierPapers = [...papers.entries()].filter(([paper]) => paper !== "export certificate");
    const agreeingAgainst = earlierPapers.filter(([, value]) => !valuesMatch(item.field, certificate, value));
    const twoAgree = agreeingAgainst.some(([, value], index) => agreeingAgainst.slice(index + 1).some(([, other]) => valuesMatch(item.field, value, other)));
    const printedDiff = earlierPapers.some(([paper, value]) => paper !== "CVS" && paper !== "cvs" && !valuesMatch(item.field, certificate, value));
    const severity = twoAgree || ((current.severity === "problem" || item.severity === "problem") && printedDiff) ? "problem" : "check";
    const listed = [["export certificate", certificate] as const, ...earlierPapers].map(([paper, value]) => {
      const matches = paper !== "export certificate" && valuesMatch(item.field, certificate, value);
      return `${paperLabel(paper)}: ${value}${paper !== "export certificate" ? (matches ? " (matches the certificate)" : " (does not match the certificate)") : ""}`;
    }).join(". ");
    const distinct = [...new Set([...papers.values()].filter((value) => value && value !== "—"))];
    const sameOnEveryPaper = distinct.length <= 1;
    out[index] = {
      ...current,
      severity,
      earlierSource: [...papers.keys()].filter((paper) => paper !== "export certificate").join(", "),
      earlierValue: distinct.filter((value) => value !== certificate)[0] ?? distinct[0] ?? null,
      paperValues: [...papers.entries()].map(([paper, value]) => ({ paper: paperLabel(paper), value })),
      confirmValues: [certificate, ...distinct.filter((value) => value !== certificate)].filter(Boolean),
      pictures: uniquePictures,
      messageEn: sentence(severity === "check"
        ? `${item.petLabel}: Check this by eye. ${sameOnEveryPaper ? `The ${item.field} needs a look.` : `The ${item.field} is not the same on every paper.`} ${listed}.`
        : `${item.petLabel}: The ${item.field} does not match. ${listed}.`),
      messageEs: sentence(severity === "check"
        ? `${item.petLabel}: Revíselo a ojo. ${item.field} no coincide en todos los papeles.`
        : `${item.petLabel}: ${item.field} no coincide.`),
    };
  }
  return out;
}

function pictureList(item: Finding): { pageId: string; label: string; field: string; date?: string }[] {
  const pictures: { pageId: string; label: string; field: string; date?: string }[] = [];
  const cropDate = item.field.includes("valid") ? item.rowDate : undefined;
  if (item.pageId) pictures.push({ pageId: item.pageId, label: item.leftLabel || "export certificate", field: item.field, date: cropDate ?? item.certificateValue ?? undefined });
  if (item.earlierPageId) pictures.push({ pageId: item.earlierPageId, label: item.rightLabel || item.earlierSource || "earlier papers", field: item.field, date: cropDate ?? item.earlierValue ?? undefined });
  return pictures;
}

function withPictures(item: Finding): Finding {
  if (item.severity !== "check" && item.severity !== "problem") return item;
  return { ...item, pictures: item.pictures ?? pictureList(item) };
}

function canonicalPaper(source: string): string {
  const text = source.trim().toLowerCase();
  if (text === "pet passport" || text === "passport") return "passport";
  if (text === "cvs") return "CVS";
  if (text.includes("certificate")) return "export certificate";
  return source.trim();
}

function valuesMatch(field: string, left: string, right: string): boolean {
  if (field === "microchip") return Boolean(normalizeChip(left) && normalizeChip(left) === normalizeChip(right));
  if (field.includes("date") || field.includes("valid")) return Boolean(parseDate(left) && parseDate(left) === parseDate(right));
  if (field.includes("batch")) return Boolean(normalizeBatch(left) && normalizeBatch(left) === normalizeBatch(right));
  return sameText(left, right);
}

function applySeverityGate(findings: Finding[], docs: DocExtraction[]): Finding[] {
  const seenValues = docs.flatMap((doc) => [
    doc.owner, doc.consignee, doc.departureDate, doc.arrivalDate,
    ...doc.pets.flatMap((pet) => [
      pet.microchip, pet.breed, pet.sex, pet.species, pet.dateOfBirth, pet.name,
      ...pet.rabies.flatMap((row) => [row.dateGiven, row.validUntil, row.batch, row.vaccineName, row.manufacturer]),
      ...pet.otherVaccines.flatMap((row) => [row.dateGiven, row.validUntil, row.batch, row.vaccineName]),
      ...pet.parasites.flatMap((row) => [row.date, row.product, row.manufacturer]),
    ]),
  ]);
  return findings.map((item) => {
    if (item.severity !== "problem") return item;
    if (item.earlierSource === "typed details") return item;
    const involved = seenValues.filter((seenValue) => seenValue.value && (seenValue.value === item.certificateValue || seenValue.value === item.earlierValue || (item.earlierValue ?? "").split(";").map((part) => part.trim()).includes(seenValue.value)));
    const printedSupport = involved.some((seenValue) => seenValue.value !== item.certificateValue && !seenValue.handwritten && seenValue.documentRole !== "cvs" && seenValue.confidence === "high" && seenValue.agreed !== false && !seenValue.implausible);
    const certificate = involved.find((seenValue) => seenValue.documentRole === "export_certificate" && seenValue.value === item.certificateValue);
    const certificateOk = !certificate || !certificate.implausible;
    const internal = /certificate shows two different|has \d+ digits|same vaccine|outside the 14 days before departure/i.test(item.messageEn);
    if (internal || (printedSupport && certificateOk)) return item;
    const messageEn = /check this by eye/i.test(item.messageEn) ? item.messageEn : item.messageEn.replace(/^([^:]+:\s*)?/, (lead) => `${lead}Check this by eye. `);
    return { ...item, severity: "check" as const, messageEn: sentence(messageEn), pictures: item.pictures ?? pictureList({ ...item, severity: "check" }) };
  });
}

function relistPapers(findings: Finding[], docs: DocExtraction[]): Finding[] {
  return findings.map((item) => {
    if (/certificate shows two different|Microchip has \d+ digits|same vaccine product/i.test(item.messageEn)) return item;
    if (!["rabies date", "rabies valid until", "rabies batch", "microchip"].includes(item.field)) return item;
    if (item.severity !== "check" && item.severity !== "problem") return item;
    const papers: { name: string; value: string; implausible: boolean; confidence: string }[] = [];
    for (const doc of docs) {
      if (!["export_certificate", "passport", "cvs", "permit"].includes(doc.role)) continue;
      const pet = doc.role === "export_certificate" ? mergeAnimalPages(doc.pets.map((item) => item), false, "export_certificate")[0] : doc.pets[0];
      if (!pet) continue;
      const row = currentRabies([pet]).row;
      const oddBatch = item.field === "rabies batch"
        ? pet.rabies.find((entry) => entry.batch.value && pet.otherVaccines.some((other) => parseDate(other.dateGiven.value) === parseDate(entry.dateGiven.value) && normalizeBatch(other.batch.value) && normalizeBatch(other.batch.value) !== normalizeBatch(entry.batch.value)))?.batch
        : undefined;
      const seenValue = item.field === "microchip" ? pet.microchip : item.field === "rabies batch" ? (doc.role === "export_certificate" ? oddBatch ?? row?.batch : row?.batch) : item.field === "rabies valid until" ? row?.validUntil : row?.dateGiven;
      if (!seenValue?.value) continue;
      papers.push({ name: doc.role === "export_certificate" ? "export certificate" : doc.role === "cvs" ? "CVS" : doc.role === "permit" ? "import permit" : doc.role, value: seenValue.value, implausible: Boolean(seenValue.implausible), confidence: seenValue.confidence });
    }
    if (papers.length < 2) return item;
    const certificate = papers.find((paper) => paper.name === "export certificate")?.value ?? item.certificateValue ?? "";
    const listed = papers
      .slice()
      .sort((left, right) => Number(right.name === "export certificate") - Number(left.name === "export certificate"))
      .map((paper) => `${paperLabel(paper.name)}: ${paper.value}${paper.name === "export certificate" ? "" : paper.confidence !== "high" ? " (unsure reading)" : valuesMatch(item.field, certificate, paper.value) ? " (matches the certificate)" : " (does not match the certificate)"}`)
      .join(". ");
    const misread = papers.some((paper) => paper.implausible);
    const distinct = [...new Set(papers.map((paper) => paper.value))];
    const dateBatch = item.field === "rabies batch" && papers.some((paper) => batchLooksLikeDate(paper.value));
    const chipDiff = item.field === "microchip" ? Math.max(0, ...papers.filter((paper) => paper.name !== "export certificate" && !valuesMatch("microchip", certificate, paper.value)).map((paper) => digitDiffs(certificate, paper.value))) : 0;
    const agreeing = papers.filter((paper) => paper.name !== "export certificate" && paper.confidence === "high" && !valuesMatch(item.field, certificate, paper.value));
    const twoHighAgree = agreeing.some((paper, index) => agreeing.slice(index + 1).some((other) => valuesMatch(item.field, paper.value, other.value)));
    const sideMedium = papers.some((paper) => (paper.name === "passport" || paper.name === "CVS") && paper.confidence === "medium");
    const severity = sideMedium ? "check" : twoHighAgree || item.severity === "problem" ? "problem" : item.severity;
    const lead = severity === "problem" ? `${item.petLabel}:` : `${item.petLabel}: Check this by eye.`;
    const detail = dateBatch
      ? "The rabies batch was read as a date, not as the sticker code."
      : chipDiff > 0 && chipDiff <= 2 && papers.some((paper) => paper.name === "CVS" && !valuesMatch("microchip", certificate, paper.value))
        ? `The CVS handwriting reads ${digitWord(chipDiff)} differently.`
        : (item.field === "microchip" ? chipLengthNote(normalizeChip(certificate), normalizeChip(papers.find((paper) => paper.name !== "export certificate")?.value)) : "")
          || (distinct.length <= 1 ? `The ${item.field} needs a look.` : `The ${item.field} is not the same on every paper.`);
    return {
      ...item,
      severity,
      certificateValue: certificate,
      earlierValue: distinct.filter((value) => value !== certificate)[0] ?? null,
      earlierSource: papers.filter((paper) => paper.name !== "export certificate").map((paper) => paper.name).join(", "),
      paperValues: papers.map((paper) => ({ paper: paperLabel(paper.name), value: paper.value })),
      confirmValues: [certificate, ...distinct.filter((value) => value !== certificate)],
      rowDate: item.field === "rabies valid until" ? currentRabies(docs.find((doc) => doc.role === "export_certificate")?.pets ?? []).row?.dateGiven.value ?? undefined : item.rowDate,
      pictures: item.field === "rabies valid until" ? (item.pictures ?? pictureList(item)).map((picture) => {
        const role = picture.label.toLowerCase().includes("passport") ? "passport" : picture.label.toLowerCase().includes("cvs") ? "cvs" : picture.label.toLowerCase().includes("permit") ? "permit" : "export_certificate";
        const row = currentRabies(docs.find((doc) => doc.role === role)?.pets ?? []).row;
        return { ...picture, date: row?.dateGiven.value ?? picture.date };
      }) : item.pictures,
      messageEn: sentence(`${lead} ${misread ? "Likely misread year. " : ""}${detail} ${listed}.`),
    };
  });
}

function finish(findings: Finding[], pets: { label: string; microchip: string | null }[], docs: DocExtraction[] = []): CheckResult {
  findings = foldFieldProblems(dedupeFindings(applySeverityGate(relistPapers(groupFieldFindings(groupSuspectValues(findings)), docs), docs))).map((item) => item.severity === "problem" ? { ...item, pictures: item.pictures?.length ? item.pictures : pictureList(item) } : item);
  const problems = findings.filter((item) => item.severity === "problem");
  const blockers = findings.filter((item) => item.severity === "unreadable" || item.severity === "missing" || item.severity === "check");
  let outcome: CheckResult["outcome"] = "all_good";
  if (problems.length) outcome = "problems";
  else if (blockers.length) outcome = "needs_look";
  const summaryEn =
    outcome === "all_good"
      ? "All good. Required values match."
      : outcome === "problems"
        ? "Problems found."
        : "Needs a look. A required value could not be read confidently, a difference needs checking by eye, or a required document is missing.";
  const summaryEs =
    outcome === "all_good"
      ? "Todo correcto. Los valores obligatorios coinciden."
      : outcome === "problems"
        ? "Problemas encontrados."
        : "Hay que revisarlo. No se pudo leer con seguridad un valor obligatorio, hay una diferencia que revisar a ojo, o falta un documento.";
  return { outcome, findings, pets, summaryEn, summaryEs };
}
