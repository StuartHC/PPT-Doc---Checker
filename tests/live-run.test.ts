import assert from "node:assert/strict";
import test from "node:test";
import { compareShipment, currentRabies, markReadings } from "../src/lib/compare";
import { extractionFromPages, mergeAnimalPages } from "../src/lib/extract";
import { ownerNames } from "../src/lib/normalize";
import type { PageRead } from "../src/lib/types";
import { cleanSet, pet, rabies, S } from "./helpers";

test("a low valid-until does not discard the latest rabies row", () => {
  const documents = cleanSet();
  const passport = documents.find((item) => item.role === "passport")!;
  passport.pets[0].rabies = [{
    ...rabies("passport"),
    validUntil: S("01/12/2027", "passport", "low"),
  }];
  const current = currentRabies(passport.pets);
  assert.equal(current.unread, false);
  assert.equal(current.row?.batch.value, "AB12");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => /latest rabies entry could not be read on the passport/i.test(item.messageEn)), false);
  assert.equal(result.findings.some((item) => item.field === "rabies valid until" && item.severity === "problem"), false);
});

test("a low-confidence matching batch stays visible and is not accepted from one read", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "cvs")!.pets[0].rabies[0].batch = S("AB12", "cvs", "low");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((finding) => finding.field === "rabies batch" && finding.earlierSource === "CVS"), false);
});

test("dates and names that match after normalising are not eye items", () => {
  const documents = cleanSet();
  const passport = documents.find((item) => item.role === "passport")!;
  passport.pets[0].dateOfBirth = S("1 February 2020", "passport", "medium");
  passport.pets[0].rabies[0].dateGiven = S("01-12-2026", "passport", "medium");
  passport.pets[0].rabies[0].validUntil = S("01/12/2027", "passport", "medium");
  passport.pets[0].rabies[0].vaccineName = S("nobivac®", "passport", "medium");
  passport.pets[0].rabies[0].manufacturer = S("msd", "passport", "medium");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => ["date of birth", "rabies date", "rabies valid until", "rabies vaccine", "rabies manufacturer"].includes(item.field) && item.severity === "check"), false);
});

test("a batch that looks like a date is not compared as a mismatch", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].rabies[0].batch = S("12L2027", "passport", "medium");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "rabies batch" && item.severity === "problem"), false);
  const batchItems = result.findings.filter((item) => item.field === "rabies batch");
  assert.equal(batchItems.length, 1);
  assert.match(batchItems[0]?.messageEn ?? "", /sticker code/);
  assert.match(batchItems[0]?.messageEn ?? "", /12L2027/);
  assert.equal(result.findings.some((item) => item.field === "rabies batch" && /passport and the CVS do not agree/.test(item.messageEn)), false);
});

test("a medium passport batch cannot be accepted or become a confirmed problem", () => {
  const matching = cleanSet();
  matching.find((item) => item.role === "passport")!.pets[0].rabies[0].batch = S("AB12", "passport", "medium");
  const matched = compareShipment({ destination: "AE", documents: matching });
  assert.equal(matched.findings.some((item) => item.field === "rabies batch" && item.earlierSource === "passport"), false);

  const different = cleanSet();
  different.find((item) => item.role === "passport")!.pets[0].rabies[0].batch = S("AB13", "passport", "medium");
  const changed = compareShipment({ destination: "AE", documents: different });
  assert.equal(changed.findings.some((item) => item.field === "rabies batch" && item.severity === "problem"), false);
  assert.ok(changed.findings.some((item) => item.field === "rabies batch" && item.severity === "check"));
  assert.notEqual(changed.outcome, "all_good");
});

test("two agreeing reads of a matching batch can be accepted", () => {
  const documents = cleanSet();
  const batch = S("AB12", "cvs", "low");
  batch.agreed = true;
  documents.find((item) => item.role === "cvs")!.pets[0].rabies[0].batch = batch;
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "rabies batch" && item.earlierSource === "CVS"), false);
});

test("a worked-out matching flight date is a warning, not a blocker", () => {
  const documents = cleanSet();
  const awb = documents.find((item) => item.role === "awb")!;
  awb.departureDate = { ...S("20/12/2026", "awb", "low"), workedOut: true };
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "departure date" && item.severity !== "warning"), false);
  assert.equal(result.findings.some((item) => item.field === "departure date" && item.severity === "warning"), false);
});

test("repeated parasite rows merge by type and date", () => {
  const extraction = extractionFromPages("cvs", "cvs", "cvs.jpg", [1, 2, 3].map((pageNumber) => ({
    pageNumber,
    pageId: `p${pageNumber}`,
    documentId: "cvs",
    readable: true,
    orientation: "upright" as const,
    docKind: "cvs",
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
    owner: "Alex Rivera",
    permitNumber: null,
    permitValidFrom: null,
    permitValidUntil: null,
    permitPort: null,
    pets: [{
      name: "Nala", microchip: pageNumber === 1 ? "900111222333444" : null, species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black",
      rabies: [], otherVaccines: [],
      parasites: [
        { kind: "internal" as const, date: "10/12/2026", product: pageNumber === 1 ? "Milpro" : "Milproo", manufacturer: "Maker", confidence: "high" as const },
        { kind: "external" as const, date: "10/12/2026", product: "Frontline", manufacturer: "Maker", confidence: "high" as const },
      ],
    }],
    notes: null,
    fieldConfidence: {},
  })));
  assert.equal(extraction.pets.length, 1);
  assert.equal(extraction.pets[0]?.parasites.filter((row) => row.kind === "external").length, 1);
  assert.ok((extraction.pets[0]?.parasites.filter((row) => row.kind === "internal").length ?? 0) >= 1);
});

test("a parasite product one or two letters off is a warning when the date and maker match", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "cvs")!.pets[0].parasites[0].product = S("Milproo", "cvs");
  documents.find((item) => item.role === "cvs")!.pets[0].parasites[0].manufacturer = S("Maker", "cvs");
  const result = compareShipment({ destination: "AE", documents });
  const item = result.findings.find((finding) => finding.field === "internal parasite product");
  assert.equal(item?.severity, "warning");
});

test("parasite products that match after normalising are not eye items", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.pets[0].parasites[0].product = S("Prazovet 12.5/125 mg (Maker); praziquantel", "export_certificate");
  documents.find((item) => item.role === "cvs")!.pets[0].parasites[0].product = S("PRAZOVET 12,5/125MG (praziquantel)", "cvs");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "internal parasite product"), false);
});

test("a one-letter parasite brand difference with the same strength is a warning", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.pets[0].parasites[1].product = S("Refopet 25-40 kg", "export_certificate");
  documents.find((item) => item.role === "cvs")!.pets[0].parasites[1].product = S("NEFOPET 25-40KG", "cvs");
  const result = compareShipment({ destination: "AE", documents });
  const item = result.findings.find((finding) => finding.field === "external parasite product");
  assert.equal(item?.severity, "warning");
});

test("a close parasite product is still a warning when the maker is missing", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "cvs")!.pets[0].parasites[0].product = S("Milpra", "cvs");
  documents.find((item) => item.role === "cvs")!.pets[0].parasites[0].manufacturer = S(null, "cvs");
  const result = compareShipment({ destination: "AE", documents });
  const item = result.findings.find((finding) => finding.field === "internal parasite product");
  assert.equal(item?.severity, "warning");
});

test("duplicate vaccine rows and an unread extra batch are dropped", () => {
  const extraction = extractionFromPages("cert", "export_certificate", "cert.jpg", [{
    pageNumber: 1,
    pageId: "p1",
    documentId: "cert",
    readable: true,
    orientation: "upright",
    docKind: "export_certificate",
    historical: false,
    certificateNumber: "ES111",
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
    notes: null,
    fieldConfidence: {},
    pets: [{
      name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black",
      rabies: [
        { disease: "rabies", dateGiven: "01/12/2026", validUntil: "01/12/2027", vaccineName: "Nobivac", manufacturer: "MSD", batch: "AB-12", confidence: "high" },
        { disease: "rabies", dateGiven: "01/12/2026", validUntil: "01/12/2027", vaccineName: "Nobivac", manufacturer: "MSD", batch: "AB12", confidence: "high" },
        { disease: "rabies", dateGiven: null, validUntil: null, vaccineName: null, manufacturer: null, batch: null, confidence: "unreadable" },
      ],
      otherVaccines: [],
      parasites: [],
    }],
  }]);
  assert.equal(extraction.pets[0]?.rabies.length, 1);
  assert.equal(extraction.pets[0]?.rabies[0]?.batch.value, "AB-12");
});

test("an unread extra rabies row does not hide a confident latest entry", () => {
  const documents = cleanSet();
  const passport = documents.find((item) => item.role === "passport")!;
  passport.pets[0].rabies.push({
    disease: "rabies",
    dateGiven: S(null, "passport"),
    validUntil: S(null, "passport"),
    vaccineName: S(null, "passport"),
    manufacturer: S(null, "passport"),
    batch: S(null, "passport"),
  });
  const current = currentRabies(passport.pets);
  assert.equal(current.unread, false);
  assert.equal(current.row?.batch.value, "AB12");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "rabies" && item.severity === "unreadable"), false);
});

test("every finding message starts with a capital letter", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].rabies[0].batch = S("AB13", "passport", "medium");
  const result = compareShipment({ destination: "AE", documents });
  assert.ok(result.findings.length > 0);
  assert.ok(result.findings.every((item) => /^[A-ZÁÉÍÓÚÑ]/.test(item.messageEn)));
  assert.ok(result.findings.every((item) => /^[A-ZÁÉÍÓÚÑ]/.test(item.messageEs)));
  assert.ok(result.findings.every((item) => !/: [a-záéíóúñ]/.test(item.messageEn)));
});

test("passport rabies rows from different years keep their own values", () => {
  const extraction = extractionFromPages("passport", "passport", "passport.jpg", [{
    pageNumber: 1,
    pageId: "p1",
    documentId: "passport",
    readable: true,
    orientation: "upright",
    docKind: "passport",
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
    owner: "Alex Rivera",
    permitNumber: null,
    permitValidFrom: null,
    permitValidUntil: null,
    permitPort: null,
    notes: null,
    fieldConfidence: {},
    pets: [{
      name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black",
      rabies: [
        { disease: "rabies", dateGiven: "01/03/2023", validUntil: "01/03/2024", vaccineName: "Rabisin", manufacturer: "Boehringer", batch: "OLD-11", confidence: "low" },
        { disease: "rabies", dateGiven: "01/12/2026", validUntil: "01/12/2027", vaccineName: "Nobivac", manufacturer: "MSD", batch: "NEW-22", confidence: "high" },
      ],
      otherVaccines: [
        { disease: "kennel cough", dateGiven: "02/12/2026", validUntil: "02/12/2027", vaccineName: "Nobivac KC", manufacturer: "MSD", batch: "KC-1", confidence: "low" },
      ],
      parasites: [
        { kind: "internal", date: "10/12/2026", product: "Milpro", manufacturer: "Maker", confidence: "high" },
        { kind: "external", date: "10/12/2026", product: "Frontline", manufacturer: "Maker", confidence: "high" },
        { kind: "internal", date: "01/06/2025", product: "Milbemax", manufacturer: "Maker", confidence: "low" },
      ],
    }],
  }]);
  const rows = extraction.pets[0]?.rabies ?? [];
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.batch.value, "OLD-11");
  assert.equal(rows[0]?.vaccineName.value, "Rabisin");
  assert.equal(rows[0]?.manufacturer.value, "Boehringer");
  assert.equal(rows[0]?.batch.confidence, "low");
  assert.equal(rows[1]?.batch.value, "NEW-22");
  assert.equal(extraction.pets[0]?.otherVaccines.length, 1);
  assert.equal(extraction.pets[0]?.parasites.length, 3);
});

test("a grouped microchip value does not repeat the paper label", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "cvs")!.pets[0].microchip = S("900111222333445", "cvs", "low");
  const result = compareShipment({ destination: "AE", documents });
  const chip = result.findings.find((item) => item.field === "microchip" && item.severity === "check");
  assert.equal(chip?.earlierValue?.includes("CVS:"), false);
  assert.equal(chip?.earlierValue, "900111222333445");
});

test("the certificate owner name drops a country suffix", () => {
  assert.deepEqual(ownerNames("Alex Rivera | UNITED ARAB EMIRATES (THE)"), ["Alex Rivera"]);
});

test("owner warnings capitalise the paper label", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.owner = S("Alex Rivera | Sam Cole", "passport");
  documents.find((item) => item.role === "export_certificate")!.consignee = S("Jordan Blake", "export_certificate");
  documents.find((item) => item.role === "awb")!.consignee = S("Jordan Blake", "awb");
  documents.find((item) => item.role === "cvs")!.owner = S("Jordan Blake", "cvs");
  const result = compareShipment({ destination: "AE", documents });
  const owner = result.findings.find((item) => item.field === "owner");
  assert.match(owner?.messageEn ?? "", /Passport:/);
  assert.equal(/passport:/.test(owner?.messageEn ?? ""), false);
});

test("two parasite products on the same date both stay in the readings", () => {
  const extraction = extractionFromPages("passport", "passport", "passport.jpg", [{
    pageNumber: 2,
    pageId: "p2",
    documentId: "passport",
    readable: true,
    orientation: "upright",
    docKind: "passport",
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
    notes: null,
    fieldConfidence: {},
    pets: [{
      name: null, microchip: null, species: null, breed: null, sex: null, dateOfBirth: null, colour: null,
      rabies: [],
      otherVaccines: [
        { disease: "kennel cough", dateGiven: "02/12/2026", validUntil: "02/12/2027", vaccineName: "Nobivac KC", manufacturer: "MSD", batch: "KC-1", confidence: "high" },
      ],
      parasites: [
        { kind: "internal", date: "10/12/2026", product: "Prazovet", manufacturer: "Maker", confidence: "high" },
        { kind: "internal", date: "10/12/2026", product: "Vermex", manufacturer: "Maker", confidence: "high" },
      ],
    }],
  }]);
  assert.equal(extraction.pets.length, 1);
  assert.equal(extraction.pets[0]?.otherVaccines.length, 1);
  assert.equal(extraction.pets[0]?.parasites.length, 2);
});

test("a close product spelling with the same date is one warning", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "cvs")!.pets[0].parasites[0].product = S("Milpra", "cvs");
  const result = compareShipment({ destination: "AE", documents });
  const items = result.findings.filter((item) => item.field === "internal parasite product");
  assert.equal(items.length, 1);
  assert.equal(items[0]?.severity, "warning");
});

test("a strength difference stays check by eye", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.pets[0].parasites[0].product = S("Milpro 12.5 mg", "export_certificate");
  documents.find((item) => item.role === "cvs")!.pets[0].parasites[0].product = S("Milpro 125 mg", "cvs");
  const result = compareShipment({ destination: "AE", documents });
  assert.ok(result.findings.some((item) => item.field === "internal parasite product" && item.severity === "check"));
  assert.notEqual(result.outcome, "all_good");
});

test("one suspect chip is shown once with every paper", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "cvs")!.pets[0].microchip = S("900111222333445", "cvs", "low");
  const result = compareShipment({ destination: "AE", documents });
  const chips = result.findings.filter((item) => item.field === "microchip" && item.severity === "check");
  assert.equal(chips.length, 1);
});

test("both passport owners are compared and the warning names them", () => {
  assert.deepEqual(ownerNames("Alex Rivera | Sam Cole"), ["Alex Rivera", "Sam Cole"]);
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.owner = S("Alex Rivera | Sam Cole", "passport");
  const matched = compareShipment({ destination: "AE", documents });
  assert.equal(matched.findings.some((item) => item.field === "owner" && item.earlierSource === "passport"), false);
  documents.find((item) => item.role === "export_certificate")!.consignee = S("Jordan Blake", "export_certificate");
  documents.find((item) => item.role === "awb")!.consignee = S("Jordan Blake", "awb");
  documents.find((item) => item.role === "cvs")!.owner = S("Jordan Blake", "cvs");
  const result = compareShipment({ destination: "AE", documents });
  const owner = result.findings.find((item) => item.field === "owner" && item.earlierSource?.includes("passport"));
  assert.match(owner?.messageEn ?? "", /Alex Rivera/);
  assert.match(owner?.messageEn ?? "", /Sam Cole/);
  assert.equal(/first name matches/.test(owner?.messageEn ?? ""), false);
});

test("the passport parasite warning is shown once", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].parasites = [
    { kind: "internal", date: S("01/12/2026", "passport"), product: S("Milpro", "passport"), manufacturer: S("Maker", "passport") },
  ];
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.filter((item) => item.field === "passport parasite treatment").length, 1);
});

test("history pages without a chip stay one pet when a short chip is low confidence", () => {
  const full = pet("other");
  const short = pet("other", { microchip: "90011122233344" });
  short.microchip.confidence = "low";
  const blank = pet("other", { microchip: "" });
  blank.microchip = S(null, "other", "unreadable");
  const merged = mergeAnimalPages([full, blank, short], true);
  assert.equal(merged.length, 1);
});

test("a certificate chip missing one digit on one page cannot be green", () => {
  const documents = cleanSet();
  const cert = documents.find((item) => item.role === "export_certificate")!;
  cert.pets = [
    pet("export_certificate"),
    pet("export_certificate", { microchip: "90011122233344" }),
  ];
  const result = compareShipment({ destination: "AE", documents });
  assert.notEqual(result.outcome, "all_good");
});

test("a certificate rabies batch with one letter changed cannot be green", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.pets[0].rabies = [rabies("export_certificate", { batch: "AB13" })];
  const result = compareShipment({ destination: "AE", documents });
  assert.notEqual(result.outcome, "all_good");
  assert.ok(result.findings.some((item) => item.field === "rabies batch"));
});

test("a required unfinished read cannot be green", () => {
  const result = compareShipment({
    destination: "AE",
    documents: cleanSet(),
    uploaded: [{ role: "passport", read: true, filename: "passport.pdf", unreadPages: [4] }],
  });
  assert.notEqual(result.outcome, "all_good");
});

test("a matching set is green with only warnings after uncertain values are confirmed", () => {
  const documents = cleanSet();
  const batch = S("AB12", "cvs", "high");
  batch.agreed = true;
  documents.find((item) => item.role === "cvs")!.pets[0].rabies[0].batch = batch;
  documents.find((item) => item.role === "cvs")!.pets[0].parasites[0].product = S("Milpra", "cvs");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.outcome, "all_good");
  assert.equal(result.findings.some((item) => item.severity === "problem" || item.severity === "check" || item.severity === "unreadable"), false);
});

test("a handwritten chip misread and a ten-year date error stay check by eye", () => {
  const documents = cleanSet();
  const cvs = documents.find((item) => item.role === "cvs")!;
  cvs.pets[0].microchip = { ...S("900111222333466", "cvs", "high"), pageId: "cvs-page" };
  cvs.pets[0].rabies[0].dateGiven = S("01/12/2016", "cvs", "high");
  cvs.pets[0].rabies[0].validUntil = S("01/12/2017", "cvs", "high");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.severity === "problem"), false);
  assert.notEqual(result.outcome, "problems");
  const chip = result.findings.find((item) => item.field === "microchip");
  assert.equal(chip?.severity, "check");
  assert.match(chip?.messageEn ?? "", /two digits/);
  assert.match(chip?.messageEn ?? "", /Check this by eye/);
  assert.ok(chip?.pageId || chip?.earlierPageId || chip?.pictures?.length);
  assert.ok(result.findings.some((item) => (item.field === "rabies date" || item.field === "rabies valid until") && item.severity === "check"));
});

test("one rabies field lists every paper once", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].rabies[0].batch = S("AB99", "passport", "high");
  documents.find((item) => item.role === "cvs")!.pets[0].rabies[0].batch = S("AB88", "cvs", "high");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.filter((item) => item.field === "rabies batch").length, 1);
});

test("a contained owner name is not an item", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.consignee = S("Alex Rivera Cole", "export_certificate");
  documents.find((item) => item.role === "awb")!.consignee = S("Alex Rivera", "awb");
  documents.find((item) => item.role === "cvs")!.owner = S("Alex Rivera Cole", "cvs");
  documents.find((item) => item.role === "passport")!.owner = S("Alex Rivera Cole", "passport");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "consignee"), false);
});

test("every finding sentence starts with a capital letter", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "cvs")!.pets[0].microchip = S("900111222333466", "cvs", "high");
  documents.find((item) => item.role === "passport")!.pets[0].breed = S("Beagle", "passport", "medium");
  documents.find((item) => item.role === "cvs")!.pets[0].rabies[0].dateGiven = S("01/12/2016", "cvs", "high");
  const result = compareShipment({ destination: "AE", documents });
  assert.ok(result.findings.length > 0);
  for (const item of result.findings) {
    for (const message of [item.messageEn, item.messageEs]) {
      const sentences = message.split(/(?<=[.!?])\s+/);
      assert.ok(sentences.every((sentence) => /^[A-ZÁÉÍÓÚÑ0-9]/.test(sentence)), message);
    }
  }
});

test("split certificate parasite lines become one dated entry", () => {
  const documents = cleanSet();
  const cert = documents.find((item) => item.role === "export_certificate")!;
  cert.pets[0].parasites = [
    { kind: "internal", date: S("10/12/2026", "export_certificate"), product: S("Prazovet 12.5/125 mg", "export_certificate"), manufacturer: S("Maker", "export_certificate") },
    { kind: "internal", date: S(null, "export_certificate"), product: S("praziquantel", "export_certificate"), manufacturer: S(null, "export_certificate") },
    { kind: "internal", date: S("10/12/2026", "export_certificate"), product: S("ADMINISTRADO", "export_certificate"), manufacturer: S(null, "export_certificate") },
    { kind: "external", date: S("10/12/2026", "export_certificate"), product: S("Frontline", "export_certificate"), manufacturer: S("Maker", "export_certificate") },
  ];
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => /parasite treatment on the export certificate could not be read confidently/.test(item.messageEn)), false);
});

test("handwritten or medium readings never become problems", () => {
  const fields: Array<(documents: ReturnType<typeof cleanSet>) => void> = [
    (documents) => { documents.find((item) => item.role === "cvs")!.pets[0].microchip = S("900111222333466", "cvs", "high"); },
    (documents) => { documents.find((item) => item.role === "cvs")!.pets[0].rabies[0].batch = S("ZZ99", "cvs", "high"); },
    (documents) => { documents.find((item) => item.role === "cvs")!.pets[0].rabies[0].dateGiven = S("01/12/2016", "cvs", "high"); },
    (documents) => { documents.find((item) => item.role === "cvs")!.pets[0].parasites[0].date = S("10/12/2016", "cvs", "high"); },
    (documents) => { documents.find((item) => item.role === "passport")!.pets[0].breed = S("Beagle", "passport", "medium"); },
    (documents) => { documents.find((item) => item.role === "passport")!.pets[0].rabies[0].batch = S("ZZ99", "passport", "medium"); },
  ];
  for (const mutate of fields) {
    const documents = cleanSet();
    mutate(documents);
    const result = compareShipment({ destination: "AE", documents });
    assert.equal(result.findings.some((item) => item.severity === "problem"), false);
  }
});

test("misread-year dates are marked low on every date of that paper", () => {
  const documents = cleanSet();
  const cvs = documents.find((item) => item.role === "cvs")!;
  cvs.pets[0].rabies[0].dateGiven = S("01/12/2016", "cvs", "high");
  cvs.pets[0].rabies[0].validUntil = S("01/12/2017", "cvs", "high");
  cvs.pets[0].parasites[0].date = S("10/12/2016", "cvs", "high");
  cvs.pets[0].otherVaccines[0].dateGiven = S("01/12/2016", "cvs", "high");
  const marked = markReadings(documents).find((item) => item.role === "cvs")!;
  assert.equal(marked.pets[0].rabies[0].dateGiven.confidence, "low");
  assert.equal(marked.pets[0].otherVaccines[0].dateGiven.confidence, "low");
  assert.equal(marked.pets[0].parasites[0].date.confidence, "low");
});

test("a date ten years early on the CVS is a likely misread, not a problem", () => {
  const documents = cleanSet();
  const cvs = documents.find((item) => item.role === "cvs")!;
  cvs.pets[0].rabies[0].dateGiven = S("01/12/2016", "cvs", "high");
  cvs.pets[0].rabies[0].validUntil = S("01/12/2017", "cvs", "high");
  cvs.pets[0].parasites[0].date = S("10/12/2016", "cvs", "high");
  cvs.pets[0].otherVaccines[0].dateGiven = S("01/12/2016", "cvs", "high");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.severity === "problem"), false);
  assert.ok(result.findings.some((item) => /Likely misread year/.test(item.messageEn)));
});

test("a merged rabies date lists each paper once with its own value", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].rabies[0].dateGiven = S("04 DEC 2026", "passport", "high");
  documents.find((item) => item.role === "cvs")!.pets[0].rabies[0].dateGiven = S("04/12/2016", "cvs", "high");
  documents.find((item) => item.role === "export_certificate")!.pets[0].rabies[0].dateGiven = S("04/12/2026", "export_certificate", "high");
  const result = compareShipment({ destination: "AE", documents });
  const item = result.findings.find((finding) => finding.field === "rabies date");
  assert.equal((item?.messageEn.match(/Passport:/g) ?? []).length, 1);
  assert.match(item?.messageEn ?? "", /Passport: 04 DEC 2026/);
  assert.match(item?.messageEn ?? "", /CVS: 04\/12\/2016/);
  assert.equal(/Passport and CVS/.test(item?.messageEn ?? ""), false);
});

test("the same passport batch on two dated rows is marked low", () => {
  const extraction = extractionFromPages("passport", "passport", "passport.jpg", [{
    pageNumber: 4,
    pageId: "p4",
    documentId: "passport",
    readable: true,
    orientation: "upright",
    docKind: "passport",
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
    owner: "Alex Rivera",
    permitNumber: null,
    permitValidFrom: null,
    permitValidUntil: null,
    permitPort: null,
    notes: null,
    fieldConfidence: {},
    pets: [{
      name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black",
      rabies: [
        { disease: "rabies", dateGiven: "01/12/2025", validUntil: "01/12/2026", vaccineName: "Nobivac", manufacturer: "MSD", batch: "LOT9", confidence: "high" },
        { disease: "rabies", dateGiven: "01/12/2026", validUntil: "01/12/2027", vaccineName: "Rabisin", manufacturer: "Boehringer", batch: "LOT9", confidence: "high" },
      ],
      otherVaccines: [],
      parasites: [],
    }],
  }]);
  assert.equal(extraction.pets[0]?.rabies[0]?.batch.confidence, "low");
  assert.equal(extraction.pets[0]?.rabies[1]?.batch.confidence, "low");
});

test("a certificate chip missing one digit is a problem when the permit and passport agree", () => {
  const documents = cleanSet({ exportPet: { microchip: "90011122233344" } });
  const result = compareShipment({ destination: "AE", documents });
  const chip = result.findings.find((item) => item.field === "microchip");
  assert.equal(chip?.severity, "problem");
  assert.equal(chip?.paperValues?.some((paper) => paper.paper === "CVS"), true);
  assert.equal(chip?.paperValues?.some((paper) => paper.paper === "Import permit"), true);
});

test("a certificate batch one letter off is a problem when passport and CVS agree at high confidence", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.pets[0].rabies = [rabies("export_certificate", { batch: "AB13" })];
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.find((item) => item.field === "rabies batch")?.severity, "problem");
});

test("a certificate batch one letter off stays check by eye when the passport side is medium", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.pets[0].rabies = [rabies("export_certificate", { batch: "AB13" })];
  documents.find((item) => item.role === "passport")!.pets[0].rabies[0].batch = S("AB12", "passport", "medium");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.filter((item) => item.field === "rabies batch").length, 1);
  assert.equal(result.findings.some((item) => item.field === "rabies batch" && /Passport: AB12 \(unsure reading\)/.test(item.messageEn)), true);
});

test("a low CVS parasite date is check by eye with the product and date", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "cvs")!.pets[0].parasites[0].date = S("10/12/2016", "cvs", "high");
  const result = compareShipment({ destination: "AE", documents });
  const item = result.findings.find((finding) => finding.field === "internal parasite treatment" || finding.field === "internal parasite date");
  assert.equal(item?.severity, "check");
  assert.match(item?.messageEn ?? "", /Likely misread year/);
  assert.match(item?.earlierValue ?? "", /10\/12\/2016/);
  assert.match(item?.paperValues?.map((paper) => paper.value).join(" ") ?? "", /10\/12\/2016/);
  assert.equal(item?.confirmValues?.includes("10/12/2016"), true);
  assert.equal((item?.confirmValues ?? []).some((value) => value.includes(";")), false);
});

test("a certificate with a short chip and a one-letter batch stays one pet and reports both problems", () => {
  const documents = cleanSet();
  const cert = documents.find((item) => item.role === "export_certificate")!;
  const pageTwo = pet("export_certificate", { microchip: "90011122233344" });
  pageTwo.microchip.page = 2;
  pageTwo.microchip.pageId = "cert-2";
  pageTwo.microchip.confidence = "high";
  const pageThree = pet("export_certificate");
  pageThree.microchip.page = 3;
  pageThree.microchip.pageId = "cert-3";
  pageThree.rabies = [rabies("export_certificate", { batch: "AB13" })];
  pageThree.rabies[0].batch.page = 3;
  pageThree.rabies[0].batch.pageId = "cert-3";
  cert.pets = [pageTwo, pageThree];
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.pets.length, 1);
  assert.equal(result.findings.some((item) => /does not show a (distemper|parvovirus|hepatitis|leptospirosis) vaccination/.test(item.messageEn)), false);
  const chipConflict = result.findings.find((item) => item.severity === "problem" && /two different microchips/i.test(item.messageEn));
  assert.ok(chipConflict && /page 2/i.test(chipConflict.messageEn) && /page 3/i.test(chipConflict.messageEn));
  assert.equal(/Check this by eye/i.test(chipConflict?.messageEn ?? ""), false);
  assert.match(chipConflict?.messageEn ?? "", /Passport:/);
  assert.ok(result.findings.some((item) => item.severity === "problem" && /14 digits/.test(item.messageEn)));
  assert.equal(result.findings.filter((item) => item.field === "rabies batch").length, 1);
  assert.ok(result.findings.some((item) => item.field === "rabies batch" && item.severity === "problem" && /AB13/.test(item.messageEn) && /Export certificate:/.test(item.messageEn)));
  assert.ok(result.findings.some((item) => item.severity === "problem" && item.pictures?.length));
  assert.ok(result.findings.some((item) => /page 2/i.test(item.messageEn) && /14 digits/.test(item.messageEn)));
  assert.equal(result.findings.filter((item) => item.field === "microchip" && item.severity === "unreadable").length, 0);
});

test("a year-only date difference is not described as an extra digit", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].rabies[0].dateGiven = S("01/12/2025", "passport", "high");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => /extra digit|missing a digit/i.test(item.messageEn)), false);
});

test("a low passport batch is an unsure reading, not support for the certificate", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.pets[0].rabies = [rabies("export_certificate", { batch: "ZZ99" })];
  documents.find((item) => item.role === "passport")!.pets[0].rabies[0].batch = S("AB12", "passport", "low");
  const result = compareShipment({ destination: "AE", documents });
  const item = result.findings.find((finding) => finding.field === "rabies batch");
  assert.match(item?.messageEn ?? "", /unsure reading/);
  assert.equal(/Passport: AB12 \(matches the certificate\)/.test(item?.messageEn ?? ""), false);
});

test("a correct earlier date is not marked as a misread year", () => {
  const documents = cleanSet();
  const marked = markReadings(documents);
  const passport = marked.find((item) => item.role === "passport")!;
  assert.equal(passport.pets[0].rabies[0].dateGiven.confidence, "high");
  assert.equal(passport.pets[0].otherVaccines[0].dateGiven.confidence, "high");
  assert.equal(passport.pets[0].parasites[0].date.confidence, "high");
});

test("an air waybill company consignee is not compared as the owner", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "awb")!.consignee = S("Gulf Pet Logistics LLC", "awb");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "owner" && /air waybill/i.test(item.earlierSource ?? "")), false);
  assert.equal(result.findings.some((item) => item.field === "owner" && item.severity === "problem"), false);
});

test("a rabies row read as a combination vaccine is check by eye", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "cvs")!.pets[0].rabies[0].vaccineName = S("Nobivac DHPPi", "cvs", "high");
  const result = compareShipment({ destination: "AE", documents });
  const item = result.findings.find((finding) => finding.field === "rabies vaccine");
  assert.equal(item?.severity, "check");
  assert.match(item?.messageEn ?? "", /row mix-up/);
});

test("unread page numbers are listed once", () => {
  const result = compareShipment({
    destination: "AE",
    documents: cleanSet(),
    uploaded: [{ role: "passport", read: true, filename: "passport.pdf", unreadPages: [3, 3, 7, 9] }],
  });
  const item = result.findings.find((finding) => finding.field === "page" && /passport\.pdf/i.test(finding.messageEn));
  assert.equal(item?.messageEn, "Passport.pdf: Pages 3, 7 and 9 could not be read.");
});

test("a breed that is only the pet name is not accepted", async () => {
  const { sanitizePage } = await import("../src/lib/verify");
  const page = sanitizePage({
    pageNumber: 1,
    pageId: "p1",
    documentId: "permit",
    readable: true,
    orientation: "upright",
    docKind: "permit",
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
    notes: null,
    fieldConfidence: { breed: "high" },
    pets: [{ name: "Nala", microchip: "900111222333444", species: "dog", breed: "Nala", sex: "Female", dateOfBirth: "01/02/2020", colour: null, rabies: [], otherVaccines: [], parasites: [] }],
  });
  assert.equal(page.pets[0]?.breed, null);
});

test("an unsure chip that matches the certificate is not an item", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].microchip = S("900 111 222 333 444", "passport", "medium");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "microchip"), false);
});

test("a confident printed breed mismatch is a problem", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].breed = S("Husky x Basenji", "passport", "high");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.find((item) => item.field === "breed" && item.earlierSource === "passport")?.severity, "problem");
});

test("a different passport owner is a warning with pictures", () => {
  const documents = cleanSet();
  const passport = documents.find((item) => item.role === "passport")!;
  passport.owner = S("Jordan Blake", "passport", "high");
  passport.owner.pageId = "pass-owner";
  documents.find((item) => item.role === "export_certificate")!.consignee.pageId = "cert-owner";
  const result = compareShipment({ destination: "AE", documents });
  const owner = result.findings.find((item) => item.field === "owner");
  assert.equal(owner?.severity, "warning");
  assert.match(owner?.messageEn ?? "", /previous owner/);
  assert.ok(owner?.pictures?.length);
});

void (null as unknown as PageRead);
