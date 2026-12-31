import { readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";

const svg = await readFile("public/icon.svg");

async function png(size, file) {
  await sharp(svg).resize(size, size).png().toFile(file);
}

await png(192, "public/icon-192.png");
await png(512, "public/icon-512.png");
await png(180, "public/apple-touch-icon.png");
await png(32, "public/favicon-32.png");

const maskable = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#EEF4FA"/>
  <g transform="translate(256 256) scale(0.78) translate(-256 -256)">
    ${svg.toString("utf8").replace(/<svg[^>]*>/, "").replace("</svg>", "")}
  </g>
</svg>`);
await sharp(maskable).resize(512, 512).png().toFile("public/icon-512-maskable.png");

const png32 = await readFile("public/favicon-32.png");
const header = Buffer.alloc(22);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(1, 4);
header.writeUInt8(32, 6);
header.writeUInt8(32, 7);
header.writeUInt8(0, 8);
header.writeUInt8(0, 9);
header.writeUInt16LE(1, 10);
header.writeUInt16LE(32, 12);
header.writeUInt32LE(png32.length, 14);
header.writeUInt32LE(22, 18);
await writeFile("src/app/favicon.ico", Buffer.concat([header, png32]));
console.log("icons written");
