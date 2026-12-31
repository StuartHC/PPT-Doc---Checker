import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import sharp from "sharp";

test("home screen manifest names the checker and points at the document icons", async () => {
  const manifest = JSON.parse(await readFile("public/manifest.webmanifest", "utf8")) as {
    name: string;
    short_name: string;
    start_url: string;
    display: string;
    theme_color: string;
    background_color: string;
    icons: { src: string; sizes: string; purpose: string }[];
  };
  assert.equal(manifest.name, "PPT Doc Checker");
  assert.equal(manifest.short_name, "Doc Checker");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.display, "browser");
  assert.equal(manifest.theme_color, "#3E6DB3");
  assert.equal(manifest.background_color, "#EEF4FA");
  assert.deepEqual(manifest.icons.map((icon) => icon.src), ["/icon-192.png", "/icon-512.png", "/icon-512-maskable.png"]);

  const svg = await readFile("public/icon.svg", "utf8");
  assert.match(svg, /#3E6DB3/);
  assert.match(svg, /clipPath id="lens"/);
  assert.match(svg, /data:image\/png;base64,/);
  assert.equal(svg.includes("#2E9E5B"), false);
  assert.equal(svg.includes("gradient"), false);

  for (const [file, size] of [["public/icon-192.png", 192], ["public/icon-512.png", 512], ["public/icon-512-maskable.png", 512], ["public/apple-touch-icon.png", 180]] as const) {
    const image = await sharp(file).metadata();
    assert.equal(image.width, size);
    assert.equal(image.height, size);
  }
});
