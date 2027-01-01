import assert from "node:assert/strict";
import test from "node:test";
import { UAE_RULES, complianceNotice } from "../src/lib/compliance";

test("UAE rules stay marked unverified until an official source is recorded", () => {
  assert.ok(UAE_RULES.every((rule) => rule.verified === false && rule.sourceUrl === null));
  assert.match(complianceNotice("AE") ?? "", /not yet tied to a verified official source/);
  assert.equal(complianceNotice("OTHER"), null);
});
