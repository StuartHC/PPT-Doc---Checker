import assert from "node:assert/strict";
import test from "node:test";
import { compareShipment } from "../src/lib/compare";
import { extractionFromPages } from "../src/lib/extract";
import { reconcileFullReads } from "../src/lib/verify";
import type { PageRead } from "../src/lib/types";
import { cleanSet, S } from "./helpers";

function page(over: Partial<PageRead> = {}): PageRead {
  return {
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
    pets: [],
    notes: null,
    fieldConfidence: { microchip: "high", breed: "high" },
    ...over,
  };
}

function vaccine(disease: string, row: number) {
  return {
    disease,
    table: "other",
    row,
    dateGiven: "01/12/2026",
    validUntil: "01/12/2027",
    vaccineName: "Nobivac",
    manufacturer: "MSD",
    batch: "AB12",
    confidence: "high" as const,
  };
}

test("two agreeing reads keep every other vaccine row", () => {
  const read = page({
    pets: [{
      name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black",
      rabies: [],
      otherVaccines: [vaccine("distemper", 1), vaccine("parvovirus", 2), vaccine("hepatitis", 3), vaccine("leptospirosis", 4)],
      parasites: [],
    }],
  });
  const reconciled = reconcileFullReads([read, structuredClone(read)]);
  assert.equal(reconciled.pets[0]?.otherVaccines.length, 4);
  const extraction = extractionFromPages("cert", "export_certificate", "cert.jpg", [reconciled]);
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.pets = extraction.pets;
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.filter((item) => item.severity === "problem" && /does not show/.test(item.messageEn)).length, 0);
});

test("internal and external parasite rows numbered 1 both survive reconcile", () => {
  const read = page({
    pets: [{
      name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black",
      rabies: [], otherVaccines: [],
      parasites: [
        { kind: "internal", table: "parasites", row: 1, date: "10/12/2026", product: "Milpro", manufacturer: "Maker", confidence: "high" },
        { kind: "external", table: "parasites", row: 1, date: "10/12/2026", product: "Frontline", manufacturer: "Maker", confidence: "high" },
      ],
    }],
  });
  const second = structuredClone(read);
  second.pets[0].parasites[0].table = "treatment";
  const reconciled = reconcileFullReads([read, second]);
  assert.equal(reconciled.pets[0]?.parasites.length, 2);
  assert.ok(reconciled.pets[0]?.parasites.some((row) => row.kind === "internal" && row.product === "Milpro"));
  assert.ok(reconciled.pets[0]?.parasites.some((row) => row.kind === "external" && row.product === "Frontline"));
});

test("reconcile writes agreed confidence onto the page marks", () => {
  const first = page({
    fieldConfidence: { microchip: "low", breed: "high" },
    pets: [{
      name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black",
      rabies: [{ disease: "rabies", table: "rabies", row: 1, dateGiven: "01/12/2026", validUntil: "01/12/2027", vaccineName: "Nobivac", manufacturer: "MSD", batch: "AB12", confidence: "high", cells: { vaccineName: "high", manufacturer: "high", batch: "high", dateGiven: "high", validUntil: "high" } }],
      otherVaccines: [], parasites: [],
    }],
  });
  const second = structuredClone(first);
  second.fieldConfidence.microchip = "high";
  const reconciled = reconcileFullReads([first, second]);
  assert.equal(reconciled.pets[0]?.microchip, "900111222333444");
  assert.notEqual(reconciled.fieldConfidence.microchip, "low");
  assert.equal(reconciled.pets[0]?.rabies[0]?.cells?.vaccineName, "high");
});

test("a close breed spelling is not a confirmed problem", () => {
  const documents = cleanSet({ exportPet: { breed: "Labrador" } });
  documents.find((item) => item.role === "passport")!.pets[0].breed = S("Labradorr", "passport");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "breed" && item.severity === "problem"), false);
  assert.notEqual(result.outcome, "problems");
});

test("rotation direction restores an upright marker", async () => {
  const sharp = (await import("sharp")).default;
  const upright = await sharp({ create: { width: 40, height: 80, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite([{ input: await sharp({ create: { width: 40, height: 12, channels: 3, background: { r: 200, g: 20, b: 20 } } }).png().toBuffer(), top: 0, left: 0 }])
    .jpeg()
    .toBuffer();
  const sideways = await sharp(upright).rotate(90).jpeg().toBuffer();
  const restored = await sharp(sideways).rotate(270).jpeg().toBuffer();
  const top = await sharp(restored).extract({ left: 0, top: 0, width: 40, height: 8 }).raw().toBuffer();
  assert.ok(top[0] > 150 && top[1] < 80);
  const { rotationSheet } = await import("../src/lib/pages");
  const sheet = await rotationSheet(sideways);
  const meta = await sharp(sheet).metadata();
  assert.ok((meta.width ?? 0) > 40 && (meta.height ?? 0) > 40);
});

test("two reconciled reads of a matching certificate stay comparable", () => {
  const read = page({
    pets: [{
      name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black",
      rabies: [{ disease: "rabies", table: "rabies", row: 1, dateGiven: "01/12/2026", validUntil: "01/12/2027", vaccineName: "Nobivac", manufacturer: "MSD", batch: "AB12", confidence: "high" }],
      otherVaccines: [vaccine("distemper", 1), vaccine("parvovirus", 2), vaccine("hepatitis", 3), vaccine("leptospirosis", 4)],
      parasites: [
        { kind: "internal", table: "parasites", row: 1, date: "10/12/2026", product: "Milpro", manufacturer: "Maker", confidence: "high" },
        { kind: "external", table: "parasites", row: 1, date: "10/12/2026", product: "Frontline", manufacturer: "Maker", confidence: "high" },
      ],
    }],
  });
  const extraction = extractionFromPages("cert", "export_certificate", "cert.jpg", [reconcileFullReads([read, structuredClone(read)])]);
  const documents = cleanSet();
  const cert = documents.find((item) => item.role === "export_certificate")!;
  cert.pets = extraction.pets;
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.severity === "problem"), false);
});

test("a low-confidence breed difference is check by eye, not a problem", () => {
  const documents = cleanSet({ exportPet: { breed: "Labrador" } });
  documents.find((item) => item.role === "passport")!.pets[0].breed = S("Husky", "passport", "low");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "breed" && item.severity === "problem"), false);
  assert.ok(result.findings.some((item) => item.field === "breed" && item.severity === "check"));
});
