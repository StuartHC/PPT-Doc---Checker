import {
  addDays,
  airportCode,
  breedTokens,
  compareIso,
  confident,
  countryCode,
  fold,
  levenshtein,
  nameTokens,
  normalizeAwb,
  normalizeBatch,
  normalizeChip,
  parseDate,
  sexGroup,
  similarText,
  speciesGroup,
} from "./normalize";
import type {
  CheckResult,
  Confidence,
  DocExtraction,
  DocRole,
  Finding,
  ParasiteRow,
  PetFields,
  Seen,
  VaccineRow,
} from "./types";

export interface CompareInput {
  destination: string;
  documents: DocExtraction[];
  uploaded?: { role: string; read: boolean; filename: string }[];
}

interface SourcePet {
  pet: PetFields;
  doc: DocExtraction;
}

const UAE_DOG_DISEASES = ["distemper", "parvovirus", "hepatitis", "leptospirosis"];
const UAE_CAT_DISEASES = ["panleukopenia", "rhinotracheitis", "calicivirus"];

export function compareShipment(input: CompareInput): CheckResult {
  const findings: Finding[] = [];
  const docs = input.documents;
  const destination = (input.destination || "AE").toUpperCase();
  const uae = destination === "AE" || destination === "DXB" || destination === "UAE";

  const passport = currentDocs(docs, "passport");
  const cvs = currentDocs(docs, "cvs");
  const awb = currentDocs(docs, "awb");
  const permit = currentDocs(docs, "permit");
  const exportCert = currentDocs(docs, "export_certificate");
  const anexo = docs.filter((doc) => doc.role === "anexo_c" || doc.docKind === "anexo_c");
  const history = docs.filter((doc) => doc.historical || doc.role === "other");

  requireDoc(findings, passport, "passport", "passport", "pet passport", "pasaporte", input.uploaded);
  requireDoc(findings, cvs, "cvs", "cvs", "CVS", "CVS", input.uploaded);
  requireDoc(findings, awb, "awb", "awb", "air waybill", "conocimiento aéreo", input.uploaded);
  requireDoc(findings, exportCert, "export certificate", "export_certificate", "export health certificate", "certificado de exportación", input.uploaded);
  if (uae) requireDoc(findings, permit, "permit", "permit", "UAE import permit", "permiso de importación de EAU", input.uploaded);

  for (const doc of docs) {
    for (const page of doc.unreadablePages) {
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
    if (doc.read) continue;
    if (findings.some((item) => item.messageEn === `${doc.filename} has not been read yet.`)) continue;
    findings.push(finding({
      severity: "unreadable",
      field: doc.role,
      messageEn: `${doc.filename} has not been read yet.`,
      messageEs: `${doc.filename} aún no se ha leído.`,
    }));
  }

  if (exportCert.length === 0) {
    return finish(findings, []);
  }

  const unreadRequired = (input.uploaded ?? []).some((doc) => !doc.read && ["passport", "cvs", "awb", "permit", "export_certificate"].includes(doc.role));
  if (unreadRequired) {
    return finish(findings, []);
  }

  const exportDoc = mergeDocs(exportCert, "export_certificate");
  const passportDoc = passport.length ? mergeDocs(passport, "passport") : null;
  const cvsDoc = cvs.length ? mergeDocs(cvs, "cvs") : null;
  const awbDoc = awb.length ? mergeDocs(awb, "awb") : null;
  const permitDoc = permit.length ? mergeDocs(permit, "permit") : null;

  const exportPets = exportDoc.pets.length ? exportDoc.pets : [blankPet()];
  const earlierPets = collectEarlierPets(passportDoc, cvsDoc, permitDoc);
  const used = new Set<number>();
  const petSummaries: { label: string; microchip: string | null }[] = [];

  exportPets.forEach((exportPet, index) => {
    const match = matchPet(exportPet, earlierPets, used);
    const label = petLabel(exportPet, index);
    petSummaries.push({ label, microchip: normalizeChip(exportPet.microchip.value) });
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
      departureDate: firstDate(exportDoc.departureDate, awbDoc?.departureDate),
    });
  });

  compareShipmentFields(findings, exportDoc, awbDoc, permitDoc, cvsDoc, passportDoc, uae);
  compareAnexo(findings, exportDoc, anexo);
  compareHistory(findings, exportDoc, history);

  return finish(findings, petSummaries);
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
}) {
  const { findings, label, exportPet, exportDoc, earlier, passportDoc, cvsDoc, permitDoc, uae, departureDate } = args;
  const passportPet = passportDoc ? findPet(passportDoc, exportPet) : null;
  const cvsPet = cvsDoc ? findPet(cvsDoc, exportPet) : null;
  const permitPet = permitDoc ? findPet(permitDoc, exportPet) : null;

  compareChip(findings, label, exportPet.microchip, [
    passportPet?.microchip,
    cvsPet?.microchip,
    permitPet?.microchip,
  ], exportDoc);

  compareIdentity(findings, label, "species", exportPet.species, passportPet?.species ?? earlier?.pet.species, "species", "especie");
  compareBreed(findings, label, exportPet.breed, passportPet?.breed ?? earlier?.pet.breed);
  compareSex(findings, label, exportPet.sex, passportPet?.sex ?? earlier?.pet.sex);
  compareDateField(findings, label, "date of birth", "fecha de nacimiento", exportPet.dateOfBirth, passportPet?.dateOfBirth ?? earlier?.pet.dateOfBirth, true);

  const currentRabies = latestRabies([passportPet, cvsPet].filter(Boolean) as PetFields[]);
  const exportRabies = latestRabies([exportPet]);
  compareRabies(findings, label, exportRabies, currentRabies, departureDate);

  if (uae) {
    compareRequiredVaccines(findings, label, exportPet, departureDate);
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
    compareDateField(findings, "Shipment", "departure date", "fecha de salida", exportDoc.departureDate, awbDoc.departureDate, true);
    compareAirport(findings, "destination airport", "aeropuerto de destino", exportDoc.destinationAirport, awbDoc.destinationAirport);
    compareAirport(findings, "departure airport", "aeropuerto de salida", exportDoc.departureAirport, awbDoc.departureAirport, false);
    compareOwner(findings, exportDoc.consignee, awbDoc.consignee, "air waybill");
  } else {
    missingValue(findings, "AWB number", "número de AWB", exportDoc.awbNumber, "air waybill");
  }

  const ownerSources: { seen: Seen; source: string }[] = [];
  if (cvsDoc?.owner.value) ownerSources.push({ seen: cvsDoc.owner, source: "CVS" });
  else if (cvsDoc?.consignee.value) ownerSources.push({ seen: cvsDoc.consignee, source: "CVS" });
  if (passportDoc?.owner.value) ownerSources.push({ seen: passportDoc.owner, source: "passport" });
  for (const source of ownerSources) {
    compareOwner(findings, exportDoc.consignee.value ? exportDoc.consignee : exportDoc.owner, source.seen, source.source);
  }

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

function compareChip(
  findings: Finding[],
  label: string,
  exportChip: Seen,
  earlier: (Seen | undefined)[],
  exportDoc: DocExtraction,
  onlySource?: string,
) {
  if (!exportChip.value || !confident(exportChip.confidence)) {
    findings.push(finding({
      severity: "unreadable",
      field: "microchip",
      petLabel: label,
      certificateValue: exportChip.value,
      messageEn: `${label}: the microchip on the export certificate could not be read confidently.`,
      messageEs: `${label}: no se pudo leer con seguridad el microchip del certificado de exportación.`,
      pageId: exportChip.pageId,
      documentId: exportDoc.documentId,
      fieldPath: "microchip",
    }));
    return;
  }
  const exportDigits = normalizeChip(exportChip.value);
  const sources = earlier.filter((item): item is Seen => Boolean(item));
  if (sources.length === 0) {
    findings.push(finding({
      severity: "unreadable",
      field: "microchip",
      petLabel: label,
      certificateValue: exportChip.value,
      messageEn: `${label}: no earlier document had a readable microchip to compare.`,
      messageEs: `${label}: ningún documento anterior tenía un microchip legible para comparar.`,
      pageId: exportChip.pageId,
      documentId: exportDoc.documentId,
      fieldPath: "pets.0.microchip",
    }));
    return;
  }
  const readable = sources.filter((source) => source.value && confident(source.confidence));
  for (const source of sources) {
    if (!source.value || !confident(source.confidence)) {
      findings.push(finding({
        severity: "unreadable",
        field: "microchip",
        petLabel: label,
        certificateValue: exportChip.value,
        earlierValue: source.value,
        earlierSource: sourceLabel(source),
        messageEn: `${label}: the microchip on ${sourceLabel(source)} could not be read confidently.`,
        messageEs: `${label}: no se pudo leer con seguridad el microchip en ${sourceLabel(source)}.`,
        pageId: source.pageId,
        documentId: source.documentId,
      }));
    }
  }
  const mismatched = readable.filter((source) => normalizeChip(source.value) !== exportDigits);
  const short = !exportDigits || exportDigits.length !== 15 || readable.some((source) => (normalizeChip(source.value) ?? "").length !== 15);
  if (mismatched.length === 0 && !short) {
    void onlySource;
    return;
  }
  const agreed = agreedEarlier(readable);
  const sourceNames = [...new Set((mismatched.length ? mismatched : readable).map((source) => sourceLabel(source)))];
  const earlierValue = agreed ?? readable[0]?.value ?? null;
  const digitNote = short ? " The number is not 15 digits." : "";
  const digitNoteEs = short ? " El número no tiene 15 dígitos." : "";
  findings.push(finding({
    severity: "problem",
    field: "microchip",
    petLabel: label,
    certificateValue: exportChip.value,
    earlierValue,
    earlierSource: sourceNames.join(", "),
    messageEn: `${label}: the microchip does not match.${digitNote}`,
    messageEs: `${label}: el microchip no coincide.${digitNoteEs}`,
    pageId: exportChip.pageId,
    documentId: exportDoc.documentId,
    fieldPath: "pets.0.microchip",
  }));
  void onlySource;
}

function agreedEarlier(sources: Seen[]): string | null {
  const values = sources.map((source) => source.value).filter((value): value is string => Boolean(value));
  if (!values.length) return null;
  const digits = values.map((value) => normalizeChip(value));
  if (digits.every((value) => value && value === digits[0])) return values[0];
  return values.join(" / ");
}

function compareIdentity(
  findings: Finding[],
  label: string,
  field: string,
  exportSeen: Seen,
  earlier: Seen | undefined,
  en: string,
  es: string,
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
      earlierSource: earlier ? sourceLabel(earlier) : "passport",
      messageEn: `${label}: ${en} could not be read confidently on the earlier papers.`,
      messageEs: `${label}: no se pudo leer con seguridad ${es} en los papeles anteriores.`,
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

function compareBreed(findings: Finding[], label: string, exportSeen: Seen, earlier: Seen | undefined) {
  if (!exportSeen.value || !confident(exportSeen.confidence)) {
    findings.push(unreadableField(label, "breed", "raza", exportSeen));
    return;
  }
  if (!earlier?.value || !confident(earlier.confidence)) {
    findings.push(finding({
      severity: "unreadable",
      field: "breed",
      petLabel: label,
      certificateValue: exportSeen.value,
      messageEn: `${label}: breed could not be read confidently on the passport.`,
      messageEs: `${label}: no se pudo leer con seguridad la raza en el pasaporte.`,
    }));
    return;
  }
  const a = breedTokens(exportSeen.value);
  const b = breedTokens(earlier.value);
  if (a.join(" ") === b.join(" ")) return;
  const aSet = new Set(a);
  const bSet = new Set(b);
  const extra = a.filter((token) => !bSet.has(token)).concat(b.filter((token) => !aSet.has(token)));
  if (extra.length > 0) {
    findings.push(finding({
      severity: "problem",
      field: "breed",
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: sourceLabel(earlier),
      messageEn: `${label}: the breed does not match.`,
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

function compareSex(findings: Finding[], label: string, exportSeen: Seen, earlier: Seen | undefined) {
  if (!exportSeen.value || !confident(exportSeen.confidence)) {
    findings.push(unreadableField(label, "sex", "sexo", exportSeen));
    return;
  }
  if (!earlier?.value || !confident(earlier.confidence)) {
    findings.push(finding({
      severity: "unreadable",
      field: "sex",
      petLabel: label,
      certificateValue: exportSeen.value,
      messageEn: `${label}: sex could not be read confidently on the passport.`,
      messageEs: `${label}: no se pudo leer con seguridad el sexo en el pasaporte.`,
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
    return;
  }
  if (a.neutered !== b.neutered && (a.neutered || b.neutered)) {
    findings.push(finding({
      severity: "warning",
      field: "sex",
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: sourceLabel(earlier),
      messageEn: `${label}: the sex wording differs, but both mean ${a.group}.`,
      messageEs: `${label}: el sexo está escrito distinto, pero ambos son ${a.group === "male" ? "macho" : "hembra"}.`,
    }));
  }
}

function compareRabies(
  findings: Finding[],
  label: string,
  exportRabies: VaccineRow | null,
  earlier: VaccineRow | null,
  departureDate: string | null,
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
      messageEn: `${label}: current rabies vaccination could not be read on the passport or CVS.`,
      messageEs: `${label}: no se pudo leer la vacuna actual de la rabia en el pasaporte o el CVS.`,
    }));
    return;
  }
  compareDateField(findings, label, "rabies date", "fecha de rabia", exportRabies.dateGiven, earlier.dateGiven, true);
  compareDateField(findings, label, "rabies valid until", "rabia válida hasta", exportRabies.validUntil, earlier.validUntil, true);
  compareBatch(findings, label, exportRabies.batch, earlier.batch);
  compareProduct(findings, label, "rabies vaccine", "vacuna de rabia", exportRabies.vaccineName, earlier.vaccineName);
  compareProduct(findings, label, "rabies manufacturer", "laboratorio de rabia", exportRabies.manufacturer, earlier.manufacturer);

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

function compareRequiredVaccines(findings: Finding[], label: string, pet: PetFields, departureDate: string | null) {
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
    const row = rows.find((item) => diseaseKey(item.disease) === disease || diseaseKey(item.vaccineName.value) === disease);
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
    if (!cvsRow?.date.value || !confident(cvsRow.date.confidence)) {
      findings.push(finding({
        severity: "unreadable",
        field: `${kind} parasite treatment`,
        petLabel: label,
        messageEn: `${label}: ${kind} parasite treatment on the CVS could not be read confidently.`,
        messageEs: `${label}: no se pudo leer con seguridad el tratamiento antiparasitario en el CVS.`,
      }));
    } else {
      const cvsDate = parseDate(cvsRow.date.value);
      if (cvsDate !== exportDate) {
        findings.push(finding({
          severity: "problem",
          field: `${kind} parasite date`,
          petLabel: label,
          certificateValue: exportRow.date.value,
          earlierValue: cvsRow.date.value,
          earlierSource: "CVS",
          messageEn: `${label}: the ${kind} parasite date does not match the CVS.`,
          messageEs: `${label}: la fecha del tratamiento ${kind === "internal" ? "interno" : "externo"} no coincide con el CVS.`,
        }));
      }
      if (exportRow.product.value && cvsRow.product.value && !similarText(exportRow.product.value, cvsRow.product.value)) {
        const close = levenshtein(fold(exportRow.product.value).replace(/ /g, ""), fold(cvsRow.product.value).replace(/ /g, "")) <= 2;
        findings.push(finding({
          severity: close ? "warning" : "problem",
          field: `${kind} parasite product`,
          petLabel: label,
          certificateValue: exportRow.product.value,
          earlierValue: cvsRow.product.value,
          earlierSource: "CVS",
          messageEn: `${label}: the ${kind} parasite product does not match the CVS.`,
          messageEs: `${label}: el producto antiparasitario no coincide con el CVS.`,
        }));
      }
    }
    const passportRow = passportPet ? latestParasite(passportPet.parasites) : null;
    if (passportRow?.date.value && cvsRow?.date.value && exportRow.date.value) {
      const passportDate = parseDate(passportRow.date.value);
      const cvsDate = parseDate(cvsRow.date.value);
      if (passportDate && cvsDate && passportDate !== cvsDate && cvsDate === exportDate) {
        findings.push(finding({
          severity: "warning",
          field: "passport parasite treatment",
          petLabel: label,
          certificateValue: exportRow.date.value,
          earlierValue: passportRow.date.value,
          earlierSource: "passport",
          messageEn: `${label}: the passport parasite entry was not updated. The CVS and export certificate agree.`,
          messageEs: `${label}: la anotación antiparasitaria del pasaporte no está actualizada. El CVS y el certificado coinciden.`,
        }));
      }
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
) {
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
  if (!earlier?.value || !confident(earlier.confidence)) {
    findings.push(finding({
      severity: "unreadable",
      field: en,
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierSource: earlier ? sourceLabel(earlier) : "earlier papers",
      messageEn: `${label}: ${en} could not be read confidently on the earlier papers.`,
      messageEs: `${label}: no se pudo leer con seguridad ${es} en los papeles anteriores.`,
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
      earlierSource: sourceLabel(earlier),
      messageEn: `${label}: ${en} on ${sourceLabel(earlier)} could not be understood.`,
      messageEs: `${label}: no se entendió ${es} en ${sourceLabel(earlier)}.`,
    }));
    return;
  }
  if (exportDate !== earlierDate) {
    findings.push(finding({
      severity: "problem",
      field: en,
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: sourceLabel(earlier),
      messageEn: `${label}: ${en} does not match.`,
      messageEs: `${label}: ${es} no coincide.`,
      pageId: exportSeen.pageId,
      fieldPath: en,
    }));
  }
}

function compareBatch(findings: Finding[], label: string, exportSeen: Seen, earlier: Seen) {
  if (!exportSeen.value || !confident(exportSeen.confidence)) {
    findings.push(unreadableField(label, "rabies batch", "lote de rabia", exportSeen));
    return;
  }
  if (!earlier.value || !confident(earlier.confidence)) {
    findings.push(finding({
      severity: "unreadable",
      field: "rabies batch",
      petLabel: label,
      certificateValue: exportSeen.value,
      messageEn: `${label}: rabies batch could not be read confidently on the passport or CVS.`,
      messageEs: `${label}: no se pudo leer con seguridad el lote de rabia en el pasaporte o el CVS.`,
    }));
    return;
  }
  if (normalizeBatch(exportSeen.value) !== normalizeBatch(earlier.value)) {
    findings.push(finding({
      severity: "problem",
      field: "rabies batch",
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: sourceLabel(earlier),
      messageEn: `${label}: the rabies batch does not match.`,
      messageEs: `${label}: el lote de rabia no coincide.`,
      pageId: exportSeen.pageId,
      fieldPath: "rabies batch",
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
) {
  if (!exportSeen.value || !confident(exportSeen.confidence) || !earlier.value || !confident(earlier.confidence)) {
    findings.push(finding({
      severity: "unreadable",
      field: en,
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: sourceLabel(earlier),
      messageEn: `${label}: ${en} could not be read confidently on both the certificate and the earlier papers.`,
      messageEs: `${label}: no se pudo leer con seguridad ${es} en el certificado y en los papeles anteriores.`,
    }));
    return;
  }
  if (fold(exportSeen.value) === fold(earlier.value)) return;
  if (similarText(exportSeen.value, earlier.value)) {
    findings.push(finding({
      severity: "warning",
      field: en,
      petLabel: label,
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: sourceLabel(earlier),
      messageEn: `${label}: ${en} spelling differs slightly.`,
      messageEs: `${label}: la ortografía de ${es} difiere un poco.`,
    }));
    return;
  }
  findings.push(mismatch(label, en, exportSeen, earlier, true));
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

function compareOwner(findings: Finding[], exportSeen: Seen, earlier: Seen, source: string) {
  if (!exportSeen.value || !earlier.value) return;
  if (!confident(exportSeen.confidence) || !confident(earlier.confidence)) {
    findings.push(finding({
      severity: "warning",
      field: "owner",
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: source,
      messageEn: `Owner name could not be read confidently on the certificate or ${source}.`,
      messageEs: `No se pudo leer con seguridad el nombre del propietario en el certificado o en ${source}.`,
    }));
    return;
  }
  const a = nameTokens(exportSeen.value);
  const b = nameTokens(earlier.value);
  if (a.join(" ") === b.join(" ")) return;
  const bSet = new Set(b);
  const shared = a.filter((token) => bSet.has(token));
  if (shared.some((token) => token.length >= 3)) {
    findings.push(finding({
      severity: "warning",
      field: "owner",
      certificateValue: exportSeen.value,
      earlierValue: earlier.value,
      earlierSource: source,
      messageEn: "The owner name differs slightly.",
      messageEs: "El nombre del propietario difiere un poco.",
    }));
    return;
  }
  findings.push(finding({
    severity: "problem",
    field: "owner",
    certificateValue: exportSeen.value,
    earlierValue: earlier.value,
    earlierSource: source,
    messageEn: "The owner name does not match.",
    messageEs: "El nombre del propietario no coincide.",
  }));
}

function latestRabies(pets: PetFields[]): VaccineRow | null {
  const rows = pets.flatMap((pet) => pet.rabies).filter((row) => row.dateGiven.value || row.batch.value);
  if (rows.length === 0) return null;
  const dated = rows
    .map((row) => ({ row, date: parseDate(row.dateGiven.value) }))
    .filter((item) => item.date);
  if (dated.length === 0) return rows[rows.length - 1];
  dated.sort((a, b) => compareIso(a.date!, b.date!));
  return dated[dated.length - 1].row;
}

function pickParasite(rows: ParasiteRow[], kind: "internal" | "external"): ParasiteRow | null {
  const matched = rows.filter((row) => row.kind === kind);
  if (matched.length) return matched[matched.length - 1];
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
          messageEn: `${doc.filename || en} has not been read yet.`,
          messageEs: `${doc.filename || es} aún no se ha leído.`,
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
  const pets: PetFields[] = [];
  for (const doc of docs) {
    for (const pet of doc.pets) {
      const chip = normalizeChip(pet.microchip.value);
      const existing = chip ? pets.find((item) => normalizeChip(item.microchip.value) === chip) : pets.length === 1 && doc.pets.length === 1 ? pets[0] : undefined;
      if (!existing) pets.push(clonePet(pet));
      else mergePet(existing, pet);
    }
  }
  merged.pets = pets;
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
  return finding({
    severity: problem ? "problem" : "warning",
    field,
    petLabel: label,
    certificateValue: exportSeen.value,
    earlierValue: earlier.value,
    earlierSource: sourceLabel(earlier),
    messageEn: `${label}: ${field} does not match.`,
    messageEs: `${label}: ${field} no coincide.`,
    pageId: exportSeen.pageId,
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
  };
}

let findingsCount = 0;

function groupProblems(findings: Finding[]): Finding[] {
  const grouped: Finding[] = [];
  const seen = new Map<string, number>();
  for (const item of findings) {
    if (item.severity !== "problem") {
      grouped.push(item);
      continue;
    }
    const key = `${item.field}|${item.petLabel}|${item.certificateValue ?? ""}`;
    const existing = seen.get(key);
    if (existing == null) {
      seen.set(key, grouped.length);
      grouped.push(item);
      continue;
    }
    const current = grouped[existing];
    const sources = [...new Set([current.earlierSource, item.earlierSource].filter((value): value is string => Boolean(value)))];
    const earlier = [...new Set([current.earlierValue, item.earlierValue].filter((value): value is string => Boolean(value)))];
    grouped[existing] = {
      ...current,
      earlierSource: sources.join(", "),
      earlierValue: earlier.join(" / ") || current.earlierValue,
    };
  }
  return grouped;
}

function finish(findings: Finding[], pets: { label: string; microchip: string | null }[]): CheckResult {
  findings = groupProblems(findings);
  const problems = findings.filter((item) => item.severity === "problem");
  const blockers = findings.filter((item) => item.severity === "unreadable" || item.severity === "missing");
  let outcome: CheckResult["outcome"] = "all_good";
  if (problems.length) outcome = "problems";
  else if (blockers.length) outcome = "needs_look";
  const summaryEn =
    outcome === "all_good"
      ? "All good. Required values match."
      : outcome === "problems"
        ? `${problems.length} problem${problems.length === 1 ? "" : "s"} found.`
        : "Needs a look. A required value could not be read confidently, or a required document is missing.";
  const summaryEs =
    outcome === "all_good"
      ? "Todo correcto. Los valores obligatorios coinciden."
      : outcome === "problems"
        ? `${problems.length} problema${problems.length === 1 ? "" : "s"}.`
        : "Hay que revisarlo. No se pudo leer con seguridad un valor obligatorio, o falta un documento.";
  return { outcome, findings, pets, summaryEn, summaryEs };
}
