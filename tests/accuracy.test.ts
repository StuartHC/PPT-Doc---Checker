import assert from "node:assert/strict";
import test from "node:test";
import { compareShipment } from "../src/lib/compare";
import { extractionFromPages } from "../src/lib/extract";
import { yearFromExecution } from "../src/lib/normalize";
import { reconcileFieldReads } from "../src/lib/reconcile";
import { pageFromText } from "../src/lib/text-extract";
import type { PageRead } from "../src/lib/types";
import { cleanSet, rabies, S } from "./helpers";

function page(over: Partial<PageRead> & Pick<PageRead, "pageNumber" | "pageId">): PageRead {
  return {
    documentId: "passport",
    readable: true,
    orientation: "upright",
    rotateNeeded: 0,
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
    pets: [],
    notes: null,
    fieldConfidence: {},
    ...over,
  };
}

test("a passport with the chip and vaccines on different pages becomes one pet", () => {
  const extraction = extractionFromPages("passport", "passport", "passport.pdf", [
    page({
      pageNumber: 1,
      pageId: "p1",
      pets: [{
        name: "Nala",
        microchip: "900111222333444",
        species: "dog",
        breed: "Labrador",
        sex: "Female",
        dateOfBirth: "01/02/2020",
        colour: "black",
        rabies: [],
        otherVaccines: [],
        parasites: [],
      }],
      fieldConfidence: { microchip: "high" },
    }),
    page({
      pageNumber: 2,
      pageId: "p2",
      pets: [{
        name: null,
        microchip: null,
        species: null,
        breed: null,
        sex: null,
        dateOfBirth: null,
        colour: null,
        rabies: [{
          disease: "rabies",
          dateGiven: "01/12/2026",
          validUntil: "01/12/2027",
          vaccineName: "Nobivac",
          manufacturer: "MSD",
          batch: "AB12",
          confidence: "high",
        }],
        otherVaccines: [],
        parasites: [],
      }],
    }),
  ]);
  assert.equal(extraction.pets.length, 1);
  assert.equal(extraction.pets[0]?.microchip.value, "900111222333444");
  assert.equal(extraction.pets[0]?.rabies[0]?.batch.value, "AB12");
});

test("two different chips on one passport are not merged", () => {
  const extraction = extractionFromPages("passport", "passport", "passport.pdf", [
    page({
      pageNumber: 1,
      pageId: "p1",
      pets: [{ name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black", rabies: [], otherVaccines: [], parasites: [] }],
    }),
    page({
      pageNumber: 2,
      pageId: "p2",
      pets: [{ name: "Kira", microchip: "900111222333555", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black", rabies: [], otherVaccines: [], parasites: [] }],
    }),
  ]);
  assert.equal(extraction.pets.length, 2);
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets = extraction.pets;
  const result = compareShipment({ destination: "AE", documents });
  assert.notEqual(result.outcome, "all_good");
  assert.ok(result.findings.some((item) => /more than one microchip/.test(item.messageEn)));
});

function batchFinding(documents: ReturnType<typeof cleanSet>, source: string) {
  const result = compareShipment({ destination: "AE", documents });
  const found = result.findings.filter((item) => item.field === "rabies batch" && (item.severity === "problem" || item.severity === "check"));
  assert.ok(found.some((item) => item.earlierSource === source || item.earlierSource?.includes(source)), `expected a batch finding naming ${source}`);
  assert.notEqual(result.outcome, "all_good");
  return result;
}

test("a one-letter batch difference on the passport only is reported against the passport", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].rabies = [rabies("passport", { batch: "AB12X" })];
  const result = batchFinding(documents, "passport");
  assert.equal(result.findings.some((item) => item.field === "rabies batch" && item.earlierSource === "CVS" && item.certificateValue === "AB12" && item.earlierValue === "AB12"), false);
});

test("a one-letter batch difference on the CVS only is reported against the CVS", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "cvs")!.pets[0].rabies = [rabies("cvs", { batch: "AB12X" })];
  batchFinding(documents, "CVS");
});

test("a one-letter batch difference on the certificate only is reported against the earlier papers", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.pets[0].rabies = [rabies("export_certificate", { batch: "AB12X" })];
  const result = compareShipment({ destination: "AE", documents });
  assert.ok(result.findings.some((item) => item.field === "rabies batch" && item.earlierSource?.includes("passport")));
  assert.ok(result.findings.some((item) => item.field === "rabies batch" && item.earlierSource?.includes("CVS")));
  assert.equal(result.outcome, "problems");
  assert.equal(result.summaryEn, "Problems found.");
});

test("a one-digit chip difference is reported against the paper that differs", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].microchip = S("900111222333445", "passport");
  const result = compareShipment({ destination: "AE", documents });
  assert.ok(result.findings.some((item) => item.field === "microchip" && (item.earlierSource?.includes("passport") || /passport/i.test(item.messageEn))));
  assert.equal(result.outcome, "problems");
});

test("two disagreeing reads never give a green light", () => {
  const disagreed = reconcileFieldReads(
    { value: "AB12A", confidence: "high" },
    { value: "AB12B", confidence: "high" },
  );
  assert.equal(disagreed.agreed, false);
  const majority = reconcileFieldReads(
    { value: "AB12A", confidence: "high" },
    { value: "AB12B", confidence: "high" },
    { value: "AB12C", confidence: "high" },
  );
  assert.equal(majority.value, null);
  assert.equal(majority.confidence, "unreadable");
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].rabies[0].batch = S("AB12", "passport", "medium");
  documents.find((item) => item.role === "export_certificate")!.pets[0].rabies[0].batch = S("ZZ99", "export_certificate", "high");
  const result = compareShipment({ destination: "AE", documents });
  assert.notEqual(result.outcome, "all_good");
  assert.ok(result.findings.some((item) => item.field === "rabies batch" && (/Check this by eye/.test(item.messageEn) || /unsure reading/.test(item.messageEn))));
});

test("a confirmed problem uses the Problems found headline even when something else needs a look", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.pets[0].rabies = [rabies("export_certificate", { batch: "ZZ99" })];
  documents.find((item) => item.role === "cvs")!.pets[0].dateOfBirth = S(null, "cvs", "unreadable");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.outcome, "problems");
  assert.equal(result.summaryEn, "Problems found.");
});

test("a day/month flight date takes the year from the execution date, including December to January", () => {
  assert.deepEqual(yearFromExecution("20/12", "16-DEC-2026"), { value: "20/12/2026", workedOut: true });
  assert.deepEqual(yearFromExecution("05/01", "28-DEC-2026"), { value: "05/01/2027", workedOut: true });
  const text = [
    "Air Waybill 999-12345678",
    "Airport of Departure MADRID (MAD)",
    "Airport of Destination DUBAI (DXB)",
    "Requested Flight/Date QR0001 (05/01)",
    "Consignee's Name and Address",
    "ALEX RIVERA",
    "Issuing Carrier",
    "Executed on 28-DEC-2026",
  ].join("\n");
  const read = pageFromText(text, 1, "p1", "d1", "awb");
  assert.equal(read?.departureDate, "05/01/2027");
  assert.equal(read?.departureDateWorkedOut, true);
  const documents = cleanSet({ exportDoc: { departureDate: S("05/01/2027", "export_certificate") } });
  documents.find((item) => item.role === "awb")!.departureDate = { ...S("05/01", "awb"), workedOut: false };
  documents.find((item) => item.role === "awb")!.arrivalDate = S("28/12/2026", "awb");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "departure date" && item.severity === "problem"), false);
});

test("the same owner with a care-of agent is not an owner difference", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.consignee = S("Alex Rivera", "export_certificate");
  documents.find((item) => item.role === "awb")!.consignee = S("Alex Rivera C/O Sample Kennel, Dubai", "awb");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "owner"), false);
});

test("clearly different owner names are stated in full", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.consignee = S("Alex Rivera", "export_certificate");
  documents.find((item) => item.role === "cvs")!.owner = S("Jordan Blake", "cvs");
  const result = compareShipment({ destination: "AE", documents });
  const owner = result.findings.find((item) => item.field === "owner" && item.earlierSource?.includes("CVS"));
  assert.ok(owner);
  assert.match(owner?.messageEn ?? "", /Alex Rivera/);
  assert.match(owner?.messageEn ?? "", /Jordan Blake/);
  assert.equal(/differs slightly/.test(owner?.messageEn ?? ""), false);
});
