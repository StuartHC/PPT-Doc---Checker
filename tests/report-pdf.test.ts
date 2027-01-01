import assert from "node:assert/strict";
import test from "node:test";
import { buildReportPdf } from "../src/lib/report-pdf";

test("a verification report is a PDF built from stored findings", () => {
  const pdf = buildReportPdf({
    title: "Sample shipment",
    destination: "AE",
    generatedAt: "2027-01-01",
    result: {
      outcome: "needs_look",
      summaryEn: "Needs a look.",
      summaryEs: "Hay que revisarlo.",
      pets: [],
      findings: [{
        id: "1",
        severity: "check",
        field: "microchip",
        petLabel: "Pet",
        certificateValue: "900111222333445",
        earlierValue: "900111222333444",
        earlierSource: "typed details",
        messageEn: "Check this by eye.",
        messageEs: "Reviselo a ojo.",
      }],
    },
  });
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.match(pdf.toString(), /does not replace official/);
});
