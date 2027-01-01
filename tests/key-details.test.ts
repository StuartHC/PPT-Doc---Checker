import assert from "node:assert/strict";
import test from "node:test";
import { compareShipment, livePageRows } from "../src/lib/compare";
import { keyDetailsError } from "../src/lib/key-details";
import type { KeyDetails, PageRead } from "../src/lib/types";
import { cleanSet, doc, pet, rabies, S } from "./helpers";

const typed: KeyDetails = {
  microchip: "900111222333444",
  rabiesDate: "2026-12-01",
  rabiesBatch: "AB12",
  breed: "Labrador",
  dateOfBirth: "2020-02-01",
  sex: "Female",
  neutered: "",
};

test("key details need a 15-digit microchip", () => {
  assert.equal(keyDetailsError({ ...typed, microchip: "90011122233344" }), "Enter the 15-digit microchip.");
  assert.equal(keyDetailsError(typed), null);
});

test("a matching certificate against typed details is all good", () => {
  const result = compareShipment({
    destination: "AE",
    documents: [
      doc("export_certificate"),
      doc("anexo_c"),
    ],
    typed,
    readOtherPapers: false,
  });
  assert.equal(result.outcome, "all_good");
  assert.equal(result.findings.filter((item) => item.severity === "problem").length, 0);
});

test("a confident certificate mismatch with typed details is a problem", () => {
  const result = compareShipment({
    destination: "AE",
    documents: [
      doc("export_certificate", { pets: [pet("export_certificate", { microchip: "900111222333445" })] }),
      doc("anexo_c"),
    ],
    typed,
    readOtherPapers: false,
  });
  assert.equal(result.outcome, "problems");
  assert.ok(result.findings.some((item) => item.field === "microchip" && item.severity === "problem" && item.earlierSource === "typed details"));
});

test("an unsure certificate read is checked by eye", () => {
  const unsure = pet("export_certificate");
  unsure.microchip = S("900111222333445", "export_certificate", "low");
  const result = compareShipment({
    destination: "AE",
    documents: [
      doc("export_certificate", { pets: [unsure] }),
      doc("anexo_c"),
    ],
    typed,
    readOtherPapers: false,
  });
  assert.notEqual(result.outcome, "problems");
  assert.ok(result.findings.some((item) => item.field === "microchip" && item.severity === "check"));
});

test("other papers are still compared when that option is on", () => {
  const result = compareShipment({ destination: "AE", documents: cleanSet(), typed, readOtherPapers: true });
  assert.equal(result.outcome, "all_good");
});

test("a live certificate page turns red on a confident mismatch", () => {
  const page = {
    pageNumber: 2,
    pets: [{
      microchip: "900111222333445",
      breed: "Labrador",
      sex: "Female",
      dateOfBirth: "01/02/2020",
      rabies: [{ dateGiven: "01/12/2026", batch: "AB12", confidence: "high", cells: { dateGiven: "high", batch: "high" } }],
    }],
    fieldConfidence: { microchip: "high", breed: "high", sex: "high", dateOfBirth: "high" },
  } as unknown as PageRead;
  const rows = livePageRows(typed, page);
  assert.equal(rows.find((row) => row.field === "microchip")?.tone, "problem");
  assert.equal(rows.find((row) => row.field === "breed")?.tone, "match");
});

test("a crossbreed label still matches the typed breeds", () => {
  const result = compareShipment({
    destination: "AE",
    documents: [
      doc("export_certificate", { pets: [pet("export_certificate", { breed: "Mestiza (Husky x Basenji)" })] }),
      doc("anexo_c"),
    ],
    typed: { ...typed, breed: "Husky x Basenji" },
    readOtherPapers: false,
  });
  assert.equal(result.findings.filter((item) => item.field === "breed" && item.severity === "problem").length, 0);
});

test("castrated is not read as the sex", () => {
  const result = compareShipment({
    destination: "AE",
    documents: [
      doc("export_certificate", { pets: [pet("export_certificate", { sex: "Castrado / Castrated" })] }),
      doc("anexo_c"),
    ],
    typed,
    readOtherPapers: false,
  });
  assert.equal(result.findings.filter((item) => item.field === "sex" && item.severity === "problem").length, 0);
  assert.ok(result.findings.some((item) => item.field === "sex" && item.severity === "check"));
});

test("an unsure exact match is a pass with a read unsure note", () => {
  const unsure = pet("export_certificate");
  unsure.microchip = S("900111222333444", "export_certificate", "low");
  const result = compareShipment({
    destination: "AE",
    documents: [
      doc("export_certificate", { pets: [unsure] }),
      doc("anexo_c"),
    ],
    typed,
    readOtherPapers: false,
  });
  assert.equal(result.outcome, "all_good");
  assert.ok(result.findings.some((item) => item.field === "microchip" && item.severity === "warning" && /Read unsure/.test(item.messageEn)));
});

test("dates are shown as day, month, year", async () => {
  const { formatDayMonthYear } = await import("../src/lib/normalize");
  assert.equal(formatDayMonthYear("2020-02-01"), "01/02/2020");
  assert.equal(formatDayMonthYear("1/2/2020"), "01/02/2020");
  const { staffDate } = await import("../src/lib/normalize");
  assert.equal(staffDate("01022020"), "01/02/2020");
});

test("a wrong typed rabies batch is a problem when the certificate read is confident", () => {
  const result = compareShipment({
    destination: "AE",
    documents: [
      doc("export_certificate", { pets: [pet("export_certificate", { rabies: [rabies("export_certificate", { batch: "ZZ99" })] })] }),
      doc("anexo_c"),
    ],
    typed,
    readOtherPapers: false,
  });
  assert.ok(result.findings.some((item) => item.field === "rabies batch" && item.severity === "problem"));
});
