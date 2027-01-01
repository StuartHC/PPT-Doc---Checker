import assert from "node:assert/strict";
import test from "node:test";
import { buildMasterRecord, chipDigitDiff, masterAsKeyDetails } from "../src/lib/master-record";
import { doc, pet } from "./helpers";

test("typed details override an uncertain passport read", () => {
  const passport = doc("passport", { pets: [pet("passport", { microchip: "90011122233344" })] });
  passport.pets[0].microchip.confidence = "low";
  const record = buildMasterRecord(passport, {
    microchip: "900111222333444",
    rabiesDate: "01/12/2026",
    rabiesBatch: "AB12",
    breed: "Labrador",
    dateOfBirth: "01/02/2020",
    sex: "Female",
    neutered: "",
  });
  assert.equal(record.fields.microchip.value, "900111222333444");
  assert.equal(record.fields.microchip.source, "typed");
  assert.equal(record.uncertain.includes("microchip"), false);
  assert.equal(masterAsKeyDetails(record)?.microchip, "900111222333444");
});

test("an unread critical passport field stays uncertain", () => {
  const passport = doc("passport");
  passport.pets[0].breed = { value: null, confidence: "unreadable" };
  const record = buildMasterRecord(passport, null);
  assert.ok(record.uncertain.includes("breed"));
  assert.equal(record.confirmed, false);
});

test("a microchip mismatch names the differing digit positions", () => {
  assert.deepEqual(chipDigitDiff("900111222333444", "900111222333445"), [15]);
});
