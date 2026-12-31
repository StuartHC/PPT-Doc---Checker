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

function readerBox(box: { x: number; y: number; w: number; h: number }, storedTurn: 90 | 180 | 270) {
  if (storedTurn === 90) return { x: 1 - box.y - box.h, y: box.x, w: box.h, h: box.w };
  if (storedTurn === 180) return { x: 1 - box.x - box.w, y: 1 - box.y - box.h, w: box.w, h: box.h };
  return { x: box.y, y: 1 - box.x - box.w, w: box.h, h: box.w };
}

test("a close-up crop is upright for every reader rotation", async () => {
  const sharp = (await import("sharp")).default;
  const { renderCloseup } = await import("../src/lib/pages");
  const field = { x: 0.2, y: 0.15, w: 0.3, h: 0.2 };
  const upright = await sharp({ create: { width: 200, height: 280, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite([
      { input: await sharp({ create: { width: 60, height: 28, channels: 3, background: { r: 210, g: 20, b: 20 } } }).png().toBuffer(), left: 40, top: 42 },
      { input: await sharp({ create: { width: 60, height: 28, channels: 3, background: { r: 20, g: 40, b: 210 } } }).png().toBuffer(), left: 40, top: 70 },
    ])
    .jpeg()
    .toBuffer();
  for (const storedTurn of [90, 180, 270] as const) {
    const stored = await sharp(upright).rotate(storedTurn).jpeg().toBuffer();
    const turn = ((360 - storedTurn) % 360) as 90 | 180 | 270;
    const crop = await renderCloseup(stored, readerBox(field, storedTurn), turn);
    const { data, info } = await sharp(crop).raw().toBuffer({ resolveWithObject: true });
    let redY = 0;
    let redN = 0;
    let blueY = 0;
    let blueN = 0;
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        const i = (y * info.width + x) * info.channels;
        if (data[i] > 150 && data[i + 1] < 80 && data[i + 2] < 80) {
          redY += y;
          redN++;
        }
        if (data[i + 2] > 150 && data[i] < 80 && data[i + 1] < 90) {
          blueY += y;
          blueN++;
        }
      }
    }
    assert.ok(redN > 20 && blueN > 20, `rotation ${storedTurn} lost the field marker`);
    assert.ok(redY / redN < blueY / blueN, `rotation ${storedTurn} did not end upright`);
  }
});
