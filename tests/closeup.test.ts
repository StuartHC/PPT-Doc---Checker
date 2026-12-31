import assert from "node:assert/strict";
import test from "node:test";
import { displayTurn, pickCloseupRegion } from "../src/lib/closeup";
import { cropWindow } from "../src/lib/pages";

test("a close-up uses the field box and ignores a neighbouring parasite line", () => {
  const regions = [
    { field: "internal parasite product", x: 0.1, y: 0.62, w: 0.5, h: 0.04 },
    { field: "external parasite product", x: 0.1, y: 0.70, w: 0.5, h: 0.04 },
    { field: "rabies batch", x: 0.55, y: 0.31, w: 0.3, h: 0.05 },
  ];
  assert.equal(pickCloseupRegion(regions, "internal parasite product")?.y, 0.62);
  assert.equal(pickCloseupRegion(regions, "external parasite product")?.y, 0.70);
  assert.equal(pickCloseupRegion(regions, "rabies batch")?.x, 0.55);
  assert.equal(pickCloseupRegion(regions, "internal parasite date")?.y, 0.62);
  assert.equal(pickCloseupRegion(regions, "external parasite date")?.y, 0.70);
});

test("a valid-until crop follows the vaccination date being compared", () => {
  const regions = [
    { field: "rabies date 01/12/2023", x: 0.08, y: 0.30, w: 0.16, h: 0.04 },
    { field: "rabies valid until 01/12/2023", x: 0.28, y: 0.30, w: 0.16, h: 0.04 },
    { field: "rabies date 04/12/2026", x: 0.08, y: 0.42, w: 0.16, h: 0.04 },
    { field: "rabies valid until 04/12/2026", x: 0.28, y: 0.42, w: 0.16, h: 0.04 },
  ];
  const passport = pickCloseupRegion(regions, "rabies valid until", "04/12/2026", "passport");
  assert.ok(passport);
  assert.ok(passport!.y > 0.36 && passport!.y < 0.42);
  assert.ok(passport!.x + passport!.w > 0.42);
  const certificate = pickCloseupRegion(regions, "rabies valid until", "04/12/2026", "export_certificate");
  assert.ok(certificate);
  assert.ok(certificate!.w < 0.5);
  assert.equal(pickCloseupRegion([{ field: "rabies date", x: 0.1, y: 0.3, w: 0.2, h: 0.04 }], "rabies valid until", "04/12/2026", "passport"), null);
});

test("a stored page crop finds the compared vaccination date", async () => {
  const sharp = (await import("sharp")).default;
  const { locateRabiesRow } = await import("../src/lib/closeup");
  const svg = `<svg width="800" height="1000" xmlns="http://www.w3.org/2000/svg">
    <rect width="800" height="1000" fill="white"/>
    <text x="60" y="320" font-size="28" font-family="DejaVu Sans">01/12/2023</text>
    <text x="280" y="320" font-size="28" font-family="DejaVu Sans">01/12/2024</text>
    <text x="60" y="460" font-size="28" font-family="DejaVu Sans">04/12/2026</text>
    <text x="280" y="460" font-size="28" font-family="DejaVu Sans">04/12/2027</text>
  </svg>`;
  const jpeg = await sharp(Buffer.from(svg)).jpeg().toBuffer();
  const row = await locateRabiesRow(jpeg, "04/12/2026", "passport");
  assert.ok(row, "the newer rabies date was not found");
  assert.ok(row!.y > 0.38 && row!.y < 0.48, `crop landed at ${row!.y}`);
  assert.ok(row!.x + row!.w > 0.4, "crop missed the valid-until cell");
});

test("a close-up crop always fully contains the field box", () => {
  const boxes = [
    { x: 0.01, y: 0.92, w: 0.2, h: 0.05 },
    { x: 0.82, y: 0.02, w: 0.16, h: 0.04 },
    { x: 0.4, y: 0.4, w: 0.12, h: 0.03 },
    { x: 0.0, y: 0.0, w: 0.3, h: 0.08 },
    { x: 0.7, y: 0.88, w: 0.28, h: 0.1 },
  ];
  for (const box of boxes) {
    const crop = cropWindow(box);
    assert.ok(crop.x <= box.x + 1e-9, `crop starts after the box at ${box.x}`);
    assert.ok(crop.y <= box.y + 1e-9, `crop starts below the box at ${box.y}`);
    assert.ok(crop.x + crop.w >= box.x + box.w - 1e-9, "crop cuts the right edge of the field");
    assert.ok(crop.y + crop.h >= box.y + box.h - 1e-9, "crop cuts the bottom edge of the field");
  }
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
