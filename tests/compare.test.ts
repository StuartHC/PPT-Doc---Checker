import assert from "node:assert/strict";
import test from "node:test";
import { compareShipment, markReadings } from "../src/lib/compare";
import { parseDate, normalizeChip } from "../src/lib/normalize";
import { pageFromText } from "../src/lib/text-extract";
import { cleanSet, doc, pet, rabies, S } from "./helpers";

test("matching invented papers give a green light", () => {
  const result = compareShipment({ destination: "AE", documents: cleanSet() });
  assert.equal(result.outcome, "all_good");
  assert.equal(result.findings.filter((item) => item.severity === "problem").length, 0);
});

test("a microchip missing a digit is a problem", () => {
  const result = compareShipment({
    destination: "AE",
    documents: cleanSet({ exportPet: { microchip: "90011122233344" } }),
  });
  assert.equal(result.outcome, "problems");
  const chipProblems = result.findings.filter((item) => item.field === "microchip" && item.severity === "problem");
  assert.equal(chipProblems.length, 1);
  assert.equal(chipProblems[0]?.certificateValue, "90011122233344");
  assert.match(chipProblems[0]?.earlierSource ?? "", /passport/);
  assert.match(chipProblems[0]?.earlierSource ?? "", /CVS/);
  assert.match(chipProblems[0]?.earlierSource ?? "", /import permit/);
  assert.equal(result.summaryEn, "Problems found.");
});

test("a wrong rabies batch is a problem", () => {
  const documents = cleanSet();
  const exportDoc = documents.find((item) => item.role === "export_certificate")!;
  exportDoc.pets[0].rabies = [rabies("export_certificate", { batch: "ZZ99" })];
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.outcome, "problems");
  assert.ok(result.findings.some((item) => item.field === "rabies batch" && item.severity === "problem"));
});

test("Male versus male neutered is not a sex failure", () => {
  const documents = cleanSet({ exportPet: { sex: "Male" } });
  documents.find((item) => item.role === "passport")!.pets[0].sex = S("MN", "passport");
  documents.find((item) => item.role === "cvs")!.pets[0].sex = S("MN", "cvs");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.outcome, "all_good");
  assert.equal(result.findings.filter((item) => item.field === "sex" && item.severity === "problem").length, 0);
});

test("Husky versus Husky x Basenji is a problem", () => {
  const documents = cleanSet({ exportPet: { breed: "Husky" } });
  documents.find((item) => item.role === "passport")!.pets[0].breed = S("Husky x Basenji", "passport");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.outcome, "problems");
  assert.ok(result.findings.some((item) => item.field === "breed" && item.severity === "problem"));
});

test("an older certificate does not override a newer rabies vaccine", () => {
  const documents = cleanSet();
  documents.push(doc("other", {
    historical: true,
    pets: [{ ...pet("other"), rabies: [rabies("other", { date: "01/12/2025", batch: "OLD1", until: "01/12/2026" })] }],
  }));
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.outcome, "all_good");
  assert.equal(result.findings.filter((item) => item.field === "rabies batch" && item.severity === "problem").length, 0);
});

test("a passport parasite date that was not updated is a warning when CVS and certificate agree", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].parasites = [
    { kind: "internal", date: S("01/12/2026", "passport"), product: S("Milpro", "passport"), manufacturer: S("Krka", "passport") },
  ];
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.outcome, "all_good");
  assert.ok(result.findings.some((item) => item.field === "passport parasite treatment" && item.severity === "warning"));
});

test("a missing required document cannot give a green light", () => {
  const documents = cleanSet().filter((item) => item.role !== "cvs");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.outcome, "needs_look");
  assert.ok(result.findings.some((item) => item.severity === "missing"));
});

test("an unreadable required value cannot give a green light", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.pets[0].microchip = S(null, "export_certificate", "unreadable");
  const result = compareShipment({ destination: "AE", documents });
  assert.notEqual(result.outcome, "all_good");
});

test("a contained owner name is not an item", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "export_certificate")!.consignee = S("Alex Rivera", "export_certificate");
  documents.find((item) => item.role === "awb")!.consignee = S("Alex Rivera Gomez", "awb");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.outcome, "all_good");
  assert.equal(result.findings.some((item) => item.field === "owner"), false);
});

test("dates and chips normalise", () => {
  assert.equal(parseDate("04 DEC 2026"), "2026-12-04");
  assert.equal(parseDate("22/12/2026"), "2026-12-22");
  assert.equal(parseDate("26/11/26"), "2026-11-26");
  assert.equal(parseDate("14/12/26"), "2026-12-14");
  assert.equal(normalizeChip("900 111 222 333 444"), "900111222333444");
});

test("air waybill text layer yields the number and destination", () => {
  const text = "Air Waybill 999-12345678 Airport of Departure MADRID (MAD) Airport of Destination DUBAI (DXB) Requested Flight/Date QR0001 (20/12) Consignee's Name and Address ALEX RIVERA Issuing Carrier PREMIER 16-DEC-2026";
  const page = pageFromText(text, 1, "p1", "d1", "awb");
  assert.equal(page?.awbNumber, "999-12345678");
  assert.match(page?.destinationAirport ?? "", /DUBAI|DXB/);
});

test("air waybill text does not take the contract wording as the consignee", () => {
  const text = [
    "Air Waybill",
    "Consignee's Name and Address",
    "Consignee's Account Number",
    "It is agreed that the goods described herein are accepted in apparent good order.",
    "Issuing Carrier's Agent Name and City",
    "999-12345678",
    "MADRID (MAD)",
    "DUBAI (DXB)",
    "ALEX RIVERA C/O SAMPLE KENNEL",
    "P.O BOX 100",
    "DUBAI",
    "UNITED ARAB EMIRATES",
    "FOR OK TO FORWARD +34 600 000 000",
    "QR0001 (20/12)",
    "16-DEC-2026",
  ].join("\n");
  const page = pageFromText(text, 1, "p1", "d1", "awb");
  assert.equal(page?.awbNumber, "999-12345678");
  assert.equal(page?.consignee, null);
});

test("import permit text yields the chip and the breed beside it", () => {
  const text = [
    "Import permit",
    "Permit Number AUD-TEST-100",
    "Microchip Number",
    "900 111 222 333 444",
    "Labrador",
    "Imported",
    "23-12-2026",
    "Expected Date of Arrival",
    "Dubai airport Port of Entry",
    "Valid till 14-03-2027",
    "Date 15-12-2026",
  ].join("\n");
  const page = pageFromText(text, 1, "p1", "d1", "permit");
  assert.equal(page?.pets[0]?.microchip, "900 111 222 333 444");
  assert.equal(page?.pets[0]?.breed, "Labrador");
});

test("a pet name in the permit breed field is unread, not a problem", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "permit")!.pets[0].breed = S("Nala", "permit");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.field === "breed" && item.severity === "problem"), false);
  assert.ok(result.findings.some((item) => item.field === "breed" && item.severity === "unreadable"));
});

test("a failed certificate page does not become a missing vaccination problem", () => {
  const documents = cleanSet();
  const result = compareShipment({
    destination: "AE",
    documents,
    uploaded: [{ role: "export_certificate", read: true, filename: "export_certificate.pdf", unreadPages: [3] }],
  });
  assert.equal(result.findings.some((item) => /does not show a .* vaccination/.test(item.messageEn)), false);
  assert.ok(result.findings.some((item) => item.field === "vaccinations" && item.severity === "unreadable"));
});

test("a two-digit CVS year is expanded before comparison", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "cvs")!.pets[0].rabies[0].dateGiven = S("01/12/26", "cvs", "high");
  documents.find((item) => item.role === "cvs")!.pets[0].rabies[0].validUntil = S("01/12/27", "cvs", "high");
  const marked = markReadings(documents).find((item) => item.role === "cvs")!;
  assert.equal(marked.pets[0].rabies[0].dateGiven.value, "01/12/2026");
  assert.equal(marked.pets[0].rabies[0].validUntil.value, "01/12/2027");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.severity === "problem"), false);
});

test("a low-confidence CVS batch that differs from the agreeing papers is not a problem", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "cvs")!.pets[0].rabies[0].batch = S("ZZ99", "cvs", "low");
  const result = compareShipment({ destination: "AE", documents });
  const item = result.findings.find((finding) => finding.field === "rabies batch" && /CVS/.test(finding.messageEn + (finding.earlierSource ?? "")));
  assert.ok(item);
  assert.notEqual(item?.severity, "problem");
});

test("the UAE parasite window is 14 days before departure", () => {
  const inside = cleanSet();
  for (const role of ["awb", "export_certificate"] as const) {
    inside.find((item) => item.role === role)!.departureDate = S("30/12/2026", role);
  }
  for (const role of ["passport", "cvs", "export_certificate"] as const) {
    inside.find((item) => item.role === role)!.pets[0].parasites[0].date = S("16/12/2026", role);
    inside.find((item) => item.role === role)!.pets[0].parasites[1].date = S("16/12/2026", role);
  }
  const ok = compareShipment({ destination: "AE", documents: inside });
  assert.equal(ok.findings.some((item) => /outside the 14 days/.test(item.messageEn)), false);

  const outside = cleanSet();
  for (const role of ["awb", "export_certificate"] as const) {
    outside.find((item) => item.role === role)!.departureDate = S("30/12/2026", role);
  }
  for (const role of ["passport", "cvs", "export_certificate"] as const) {
    outside.find((item) => item.role === role)!.pets[0].parasites[0].date = S("14/12/2026", role);
    outside.find((item) => item.role === role)!.pets[0].parasites[1].date = S("14/12/2026", role);
  }
  const flagged = compareShipment({ destination: "AE", documents: outside });
  assert.equal(flagged.findings.some((item) => item.field === "internal parasite treatment" && item.severity === "problem" && /outside the 14 days/.test(item.messageEn)), true);
});

test("a passport valid-until year far from departure is unread", () => {
  const documents = cleanSet();
  documents.find((item) => item.role === "passport")!.pets[0].rabies[0].validUntil = S("01/12/2021", "passport", "high");
  const marked = markReadings(documents).find((item) => item.role === "passport")!;
  assert.equal(marked.pets[0].rabies[0].validUntil.value, null);
  assert.equal(marked.pets[0].rabies[0].validUntil.confidence, "unreadable");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.findings.some((item) => item.severity === "problem" && /2021/.test(item.messageEn + (item.earlierValue ?? ""))), false);
});

test("an unread export certificate cannot be treated as a missing vaccine", () => {
  const documents = cleanSet();
  const exportDoc = documents.find((item) => item.role === "export_certificate")!;
  exportDoc.unreadablePages = [1, 2];
  exportDoc.pets = [];
  exportDoc.awbNumber = S(null, "export_certificate", "unreadable");
  const result = compareShipment({ destination: "AE", documents });
  assert.equal(result.outcome, "needs_look");
  assert.equal(result.findings.filter((item) => item.severity === "problem").length, 0);
});
