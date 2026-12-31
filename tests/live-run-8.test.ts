import assert from "node:assert/strict";
import test from "node:test";
import { compareShipment, currentRabies } from "../src/lib/compare";
import { extractionFromPages } from "../src/lib/extract";
import { reconcileFullReads } from "../src/lib/verify";
import type { PageRead } from "../src/lib/types";
import { cleanSet, S } from "./helpers";

function page(over: Partial<PageRead> = {}): PageRead {
  return {
    pageNumber: 1,
    pageId: "p1",
    documentId: "cvs",
    readable: true,
    orientation: "upright",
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
    pets: [],
    notes: null,
    fieldConfidence: {},
    ...over,
  };
}

test("a weaker same-date rabies duplicate is not the row compared", () => {
  const documents = cleanSet();
  const cvs = documents.find((item) => item.role === "cvs")!;
  cvs.pets[0].rabies = [
    {
      disease: "rabies",
      dateGiven: S("01/12/2026", "cvs"),
      validUntil: S("01/12/2027", "cvs"),
      vaccineName: S("Nobivac", "cvs"),
      manufacturer: S("MSD", "cvs"),
      batch: S("AB12", "cvs"),
    },
    {
      disease: "rabies",
      dateGiven: S("01/12/2026", "cvs"),
      validUntil: S(null, "cvs"),
      vaccineName: S("RABIXX", "cvs", "low"),
      manufacturer: S(null, "cvs"),
      batch: S(null, "cvs"),
    },
  ];
  const current = currentRabies(cvs.pets);
  assert.equal(current.row?.batch.value, "AB12");
  assert.equal(current.row?.vaccineName.value, "Nobivac");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.earlierValue === "RABIXX"), false);
});

test("same-date rabies rows from two reads merge and the fuller row is compared", () => {
  const full = {
    disease: "rabies",
    table: "rabies",
    row: 1,
    dateGiven: "01/12/2026",
    validUntil: "01/12/2027",
    vaccineName: "Nobivac",
    manufacturer: "MSD",
    batch: "AB12",
    confidence: "high" as const,
    cells: { dateGiven: "high" as const, validUntil: "high" as const, vaccineName: "high" as const, manufacturer: "high" as const, batch: "high" as const },
  };
  const poor = {
    disease: "rabies",
    table: "rabies",
    row: 2,
    dateGiven: "01/12/2026",
    validUntil: null,
    vaccineName: "RABIXX",
    manufacturer: null,
    batch: null,
    confidence: "low" as const,
  };
  const first = page({
    pets: [{
      name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black",
      rabies: [full], otherVaccines: [], parasites: [],
    }],
  });
  const second = structuredClone(first);
  second.pets[0].rabies = [full, poor];
  const reconciled = reconcileFullReads([first, second]);
  assert.equal(reconciled.pets[0]?.rabies.length, 1);
  assert.equal(reconciled.pets[0]?.rabies[0]?.batch, "AB12");
  assert.equal(reconciled.pets[0]?.rabies[0]?.vaccineName, "Nobivac");
  const extraction = extractionFromPages("cvs", "cvs", "cvs.jpg", [reconciled]);
  const current = currentRabies(extraction.pets);
  assert.equal(current.row?.batch.value, "AB12");
  assert.equal(current.row?.vaccineName.value, "Nobivac");
});

test("two agreeing reads of a matching batch and vaccine are accepted", () => {
  const documents = cleanSet();
  const passport = documents.find((item) => item.role === "passport")!;
  passport.pets[0].rabies[0].batch = { ...S("AB12", "passport", "low"), agreed: true, reads: ["AB12", "AB12"] };
  passport.pets[0].rabies[0].vaccineName = { ...S("Nobivac", "passport", "low"), agreed: true, reads: ["Nobivac", "nobivac"] };
  documents.find((item) => item.role === "export_certificate")!.pets[0].rabies[0].vaccineName = S("NOBIVAC", "export_certificate");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "rabies batch" && item.earlierSource === "passport"), false);
  assert.equal(result.findings.some((item) => item.field === "rabies vaccine"), false);
});

test("a single low-confidence matching batch is still check by eye", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].rabies[0].batch = S("AB12", "passport", "low");
  const result = compareShipment({ destination: "AE", documents });
  assert.ok(result.findings.some((item) => item.field === "rabies batch" && item.severity === "check"));
});

test("split parasite product and ingredients become one treatment row", () => {
  const extraction = extractionFromPages("cert", "export_certificate", "cert.jpg", [page({
    documentId: "cert",
    docKind: "export_certificate",
    pets: [{
      name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black",
      rabies: [], otherVaccines: [],
      parasites: [
        { kind: "internal", date: "10/12/2026", product: "Milpro", manufacturer: "Maker", confidence: "high" },
        { kind: "internal", date: "10/12/2026", product: "milbemycin oxime", manufacturer: null, confidence: "low" },
        { kind: "external", date: "10/12/2026", product: "Frontline", manufacturer: "Maker", confidence: "high" },
      ],
    }],
  })]);
  assert.equal(extraction.pets[0]?.parasites.length, 2);
  const internal = extraction.pets[0]?.parasites.find((row) => row.kind === "internal");
  assert.match(internal?.product.value ?? "", /Milpro/i);
  assert.match(internal?.product.value ?? "", /milbemycin/i);
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.pets = extraction.pets;
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => /parasite treatment on the export certificate could not be read confidently/.test(item.messageEn)), false);
});

test("generated pages at 0, 90, 180 and 270 end upright, and an upright page stays at 0", async () => {
  const sharp = (await import("sharp")).default;
  const { makeUpright, rotationSheet } = { ...(await import("../src/lib/orient")), ...(await import("../src/lib/pages")) };
  const svg = `<svg width="420" height="560" xmlns="http://www.w3.org/2000/svg">
    <rect width="420" height="560" fill="white"/>
    <rect x="0" y="0" width="420" height="28" fill="rgb(200,20,20)"/>
    <text x="24" y="80" font-size="28" font-family="DejaVu Sans, sans-serif" fill="black">EXPORT HEALTH CERTIFICATE</text>
    <text x="24" y="130" font-size="22" font-family="DejaVu Sans, sans-serif" fill="black">Animal name Nala breed Labrador retriever</text>
    <text x="24" y="170" font-size="22" font-family="DejaVu Sans, sans-serif" fill="black">Rabies vaccine given on the first of December</text>
    <text x="24" y="210" font-size="22" font-family="DejaVu Sans, sans-serif" fill="black">This generated page is upright and readable.</text>
  </svg>`;
  const upright = await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
  async function topIsRed(jpeg: Buffer) {
    const meta = await sharp(jpeg).metadata();
    const { data } = await sharp(jpeg).extract({ left: 0, top: 0, width: meta.width ?? 1, height: 8 }).raw().toBuffer({ resolveWithObject: true });
    let red = 0;
    for (let i = 0; i < data.length; i += 3) if (data[i] > 150 && data[i + 1] < 80) red++;
    return red > 20;
  }
  const stayed = await makeUpright(upright, "");
  assert.equal(stayed.rotateNeeded, 0);
  assert.equal(await topIsRed(stayed.jpeg), true);
  for (const degrees of [90, 180, 270] as const) {
    const turned = await sharp(upright).rotate(degrees).jpeg().toBuffer();
    const fixed = await makeUpright(turned, "");
    assert.equal(await topIsRed(fixed.jpeg), true, `rotation ${degrees} did not end upright`);
  }
  const sheet = await rotationSheet(upright);
  const sheetMeta = await sharp(sheet).metadata();
  const panelW = Math.round((sheetMeta.width ?? 0) / 2);
  const topLeft = await sharp(sheet).extract({ left: 0, top: 0, width: panelW, height: 12 }).raw().toBuffer();
  assert.ok(topLeft[0] > 140);
});

test("a reduced 2200 px page still reports the upright rotation", async () => {
  const sharp = (await import("sharp")).default;
  const { makeUpright } = await import("../src/lib/orient");
  const svg = `<svg width="2200" height="2800" xmlns="http://www.w3.org/2000/svg">
    <rect width="2200" height="2800" fill="white"/>
    <rect x="0" y="0" width="2200" height="40" fill="rgb(200,20,20)"/>
    <text x="80" y="160" font-size="64" font-family="DejaVu Sans, sans-serif" fill="black">EXPORT HEALTH CERTIFICATE</text>
    <text x="80" y="250" font-size="44" font-family="DejaVu Sans, sans-serif" fill="black">Animal name Nala breed Labrador retriever colour black</text>
    <text x="80" y="330" font-size="44" font-family="DejaVu Sans, sans-serif" fill="black">Rabies vaccine given on the first of December</text>
  </svg>`;
  const upright = await sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
  const started = Date.now();
  const stayed = await makeUpright(upright, "");
  assert.equal(stayed.rotateNeeded, 0);
  const sideways = await sharp(upright).rotate(90).jpeg().toBuffer();
  const fixed = await makeUpright(sideways, "");
  assert.equal(fixed.rotateNeeded, 270);
  assert.ok(Date.now() - started < 20_000);
});

test("unread pages are listed once per document", () => {
  const documents = cleanSet();
  const result = compareShipment({
    destination: "AE",
    documents,
    uploaded: [{ role: "passport", read: false, filename: "passport.pdf", unreadPages: [1, 2] }],
  });
  const unread = result.findings.filter((item) => /still needs to be read|could not be read/.test(item.messageEn) && /passport/i.test(item.messageEn));
  assert.equal(unread.length, 1);
});

test("leptospirosis rows with slightly different labels merge", () => {
  const extraction = extractionFromPages("cert", "export_certificate", "cert.jpg", [page({
    documentId: "cert",
    docKind: "export_certificate",
    pets: [{
      name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black",
      rabies: [],
      otherVaccines: [
        { disease: "leptospirosis", dateGiven: "01/12/2026", validUntil: "01/12/2027", vaccineName: "Nobivac", manufacturer: "MSD", batch: "AB12", confidence: "high" },
        { disease: "Lepto", dateGiven: "01/12/2026", validUntil: "01/12/2027", vaccineName: "Nobivac L4", manufacturer: "MSD", batch: "AB12", confidence: "high" },
      ],
      parasites: [],
    }],
  })]);
  assert.equal(extraction.pets[0]?.otherVaccines.filter((row) => /lepto/i.test(row.disease ?? "")).length, 1);
});
