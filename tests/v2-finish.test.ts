import assert from "node:assert/strict";
import test from "node:test";
import { rulesFor } from "../src/lib/compliance";
import { canApprove, correctiveAction, findingStatus } from "../src/lib/finding-status";
import { buildReportPdf } from "../src/lib/report-pdf";
import type { Finding } from "../src/lib/types";

const problem: Finding = {
  id: "1",
  severity: "problem",
  field: "microchip",
  petLabel: "Pet",
  certificateValue: "900111222333445",
  earlierValue: "900111222333444",
  earlierSource: "typed details",
  messageEn: "The microchip differs.",
  messageEs: "El microchip no coincide.",
};

test("finding statuses and approval stay closed while a critical mismatch remains", () => {
  assert.equal(findingStatus("problem"), "critical");
  assert.equal(findingStatus("missing"), "missing");
  assert.match(correctiveAction(problem, "en"), /Correct the paper/);
  assert.equal(canApprove([problem], "problems"), false);
  assert.equal(canApprove([], "all_good"), true);
});

test("destination rules stay unverified and a report names the internal record", () => {
  assert.ok(rulesFor("AE").every((rule) => rule.verified === false && !rule.sourceUrl));
  assert.equal(rulesFor("OTHER").length, 0);
  const pdf = buildReportPdf({
    title: "Sample shipment",
    destination: "AE",
    origin: "ES",
    travelDate: "02/01/2027",
    generatedAt: "2027-01-01",
    documents: ["export_certificate"],
    rules: rulesFor("AE"),
    result: {
      outcome: "problems",
      summaryEn: "Problems found.",
      summaryEs: "Hay problemas.",
      pets: [{ label: "Pet", microchip: "900111222333444" }],
      findings: [problem],
    },
  });
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.match(pdf.toString("latin1"), /does not replace official/);
  assert.match(pdf.toString("latin1"), /Unverified/);
});
