import assert from "node:assert/strict";
import test from "node:test";
import { displayTurn, pickCloseupRegion } from "../src/lib/closeup";

test("a close-up uses the field box and ignores a neighbouring parasite line", () => {
  const regions = [
    { field: "internal parasite product", x: 0.1, y: 0.62, w: 0.5, h: 0.04 },
    { field: "external parasite product", x: 0.1, y: 0.70, w: 0.5, h: 0.04 },
    { field: "rabies batch", x: 0.55, y: 0.31, w: 0.3, h: 0.05 },
  ];
  assert.equal(pickCloseupRegion(regions, "internal parasite product")?.y, 0.62);
  assert.equal(pickCloseupRegion(regions, "external parasite product")?.y, 0.70);
  assert.equal(pickCloseupRegion(regions, "rabies batch")?.x, 0.55);
  assert.equal(pickCloseupRegion(regions, "internal parasite date"), null);
});

test("display turn follows the stored page rotation", () => {
  assert.equal(displayTurn(180, { rotateNeeded: 90 } as never), 180);
  assert.equal(displayTurn(0, { rotateNeeded: 180 } as never), 180);
  assert.equal(displayTurn(null, null), 0);
});
