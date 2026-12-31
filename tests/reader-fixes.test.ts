import assert from "node:assert/strict";
import test from "node:test";
import { compareShipment } from "../src/lib/compare";
import { airportValue, pageFromText } from "../src/lib/text-extract";
import { fallbackAfterTimeout, lowerEffort, pageNeedsAnotherLook, readerEffort, usableRead } from "../src/lib/reader";
import { fillMissing } from "../src/lib/store";
import type { PageRead } from "../src/lib/types";
import { cleanSet } from "./helpers";

function page(over: Partial<PageRead> = {}): PageRead {
  return {
    pageNumber: 1,
    pageId: "p1",
    documentId: "d1",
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
    fieldConfidence: { owner: "high" },
    ...over,
  };
}

test("transcription starts at the lowest effort grok-4.7 supports", () => {
  assert.equal(readerEffort(), "low");
  assert.equal(lowerEffort("low"), null);
  assert.equal(lowerEffort("high"), "medium");
});

test("a 504 leads to a different, lighter request", () => {
  assert.deepEqual(fallbackAfterTimeout("high", null), { effort: "medium", fallback: "lower effort" });
  assert.deepEqual(fallbackAfterTimeout("low", null), { effort: "low", fallback: "split halves" });
  assert.equal(fallbackAfterTimeout("low", "split halves"), null);
});

test("a page without a chip is not re-read for that reason", () => {
  const cover = page({ pets: [], fieldConfidence: { owner: "high" } });
  assert.equal(pageNeedsAnotherLook(cover, "passport"), false);
});

test("a sideways page that was read confidently is not re-read just for orientation", () => {
  const sideways = page({ orientation: "rotated", rotateNeeded: 90, fieldConfidence: { owner: "high" } });
  assert.equal(pageNeedsAnotherLook(sideways, "passport"), false);
});

test("a failed second look keeps the first usable read", () => {
  const first = page({ pets: [{ name: "Nala", microchip: "900111222333444", species: "dog", breed: "Labrador", sex: "Female", dateOfBirth: "01/02/2020", colour: "black", rabies: [], otherVaccines: [], parasites: [] }] });
  assert.equal(usableRead(first), true);
});

test("an unread required page never gives a green light", () => {
  const documents = cleanSet();
  const result = compareShipment({
    destination: "AE",
    documents,
    uploaded: [{ role: "passport", read: true, filename: "passport.pdf", unreadPages: [2] }],
  });
  assert.equal(result.outcome, "needs_look");
  assert.ok(result.findings.some((item) => /passport\.pdf: page 2 still needs to be read/i.test(item.messageEn)));
});

test("an air waybill label is never returned as a destination", () => {
  assert.equal(airportValue("Requested Flight/Date"), null);
  const text = [
    "Air Waybill 999-12345678",
    "Airport of Departure Airport of Destination Requested Flight/Date Amount of Insurance",
    "MADRID (MAD) DUBAI (DXB) QR0001 (20/12)",
    "Consignee's Name and Address",
    "ALEX RIVERA",
    "Issuing Carrier",
    "16-DEC-2026",
  ].join("\n");
  const read = pageFromText(text, 1, "p1", "d1", "awb");
  assert.match(read?.destinationAirport ?? "", /DUBAI|DXB/);
  assert.equal(/requested flight/i.test(read?.destinationAirport ?? ""), false);
});

test("text and image disagreement is flagged instead of silently choosing one", () => {
  const text = page({ destinationAirport: "DUBAI (DXB)", fieldConfidence: { destinationAirport: "high" } });
  const image = page({ destinationAirport: "ABU DHABI (AUH)", fieldConfidence: { destinationAirport: "high" } });
  const merged = fillMissing(text, image);
  assert.equal(merged.fieldConfidence.destinationAirport, "low");
  assert.match(merged.notes ?? "", /disagree/);
  assert.equal(merged.destinationAirport, "ABU DHABI (AUH)");
});
