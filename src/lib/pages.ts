import sharp from "sharp";

export interface RenderedPage {
  pageNumber: number;
  jpeg: Buffer;
  width: number;
  height: number;
  textLayer: string;
}

const MAX_EDGE = 2200;
const MAX_PAGES = 20;

export async function renderUpload(bytes: Buffer, mime: string, filename: string): Promise<RenderedPage[]> {
  if (mime === "application/pdf" || filename.toLowerCase().endsWith(".pdf")) {
    return renderPdf(bytes);
  }
  if (!mime.startsWith("image/") && !/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(filename)) {
    throw new Error("Upload a PDF or a photo.");
  }
  const jpeg = await sharp(bytes, { failOn: "none" })
    .rotate()
    .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
  const meta = await sharp(jpeg).metadata();
  return [{
    pageNumber: 1,
    jpeg,
    width: meta.width ?? 0,
    height: meta.height ?? 0,
    textLayer: "",
  }];
}

export async function countUploadPages(bytes: Buffer, mime: string, filename: string): Promise<number> {
  if (mime === "application/pdf" || filename.toLowerCase().endsWith(".pdf")) {
    const mupdf = await import("mupdf");
    const doc = mupdf.Document.openDocument(bytes, "application/pdf");
    const count = doc.countPages();
    if (count > MAX_PAGES) {
      throw new Error(`This PDF has ${count} pages. Split it so each upload has at most ${MAX_PAGES} pages.`);
    }
    return count;
  }
  return 1;
}

export async function renderUploadPage(bytes: Buffer, mime: string, filename: string, pageNumber: number): Promise<RenderedPage> {
  if (mime === "application/pdf" || filename.toLowerCase().endsWith(".pdf")) {
    return renderPdfPage(bytes, pageNumber);
  }
  const pages = await renderUpload(bytes, mime, filename);
  const page = pages[0];
  if (!page) throw new Error("Could not prepare that photo.");
  return page;
}

async function renderPdf(bytes: Buffer): Promise<RenderedPage[]> {
  const count = await countUploadPages(bytes, "application/pdf", "file.pdf");
  const pages: RenderedPage[] = [];
  for (let pageNumber = 1; pageNumber <= count; pageNumber++) {
    pages.push(await renderPdfPage(bytes, pageNumber));
  }
  return pages;
}

async function renderPdfPage(bytes: Buffer, pageNumber: number): Promise<RenderedPage> {
  const mupdf = await import("mupdf");
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  const page = doc.loadPage(pageNumber - 1);
  const bounds = page.getBounds();
  const width = Math.max(1, bounds[2] - bounds[0]);
  const height = Math.max(1, bounds[3] - bounds[1]);
  const scale = Math.min(2.4, MAX_EDGE / Math.max(width, height));
  const pixmap = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
  const png = Buffer.from(pixmap.asPNG());
  const jpeg = await sharp(png).jpeg({ quality: 85 }).toBuffer();
  const textLayer = page.toStructuredText("preserve-whitespace").asText().replace(/[ \t]+\n/g, "\n").trim();
  return {
    pageNumber,
    jpeg,
    width: pixmap.getWidth(),
    height: pixmap.getHeight(),
    textLayer,
  };
}

export async function splitJpegHalves(jpeg: Buffer): Promise<{ top: Buffer; bottom: Buffer }> {
  const image = sharp(jpeg);
  const meta = await image.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const overlap = Math.round(height * 0.12);
  const mid = Math.round(height / 2);
  const topHeight = Math.min(height, mid + overlap);
  const bottomTop = Math.max(0, mid - overlap);
  const top = await sharp(jpeg).extract({ left: 0, top: 0, width, height: topHeight }).jpeg({ quality: 85 }).toBuffer();
  const bottom = await sharp(jpeg).extract({ left: 0, top: bottomTop, width, height: height - bottomTop }).jpeg({ quality: 85 }).toBuffer();
  return { top, bottom };
}

export async function rotateJpeg(jpeg: Buffer, degrees: 90 | 180 | 270): Promise<Buffer> {
  return sharp(jpeg).rotate(degrees).jpeg({ quality: 85 }).toBuffer();
}

export async function rotationSheet(jpeg: Buffer): Promise<Buffer> {
  const panels = [];
  for (const degrees of [0, 90, 180, 270] as const) {
    const turned = degrees ? await rotateJpeg(jpeg, degrees) : jpeg;
    panels.push(await sharp(turned).resize({ width: 420, height: 420, fit: "inside" }).jpeg().toBuffer());
  }
  const metas = await Promise.all(panels.map((panel) => sharp(panel).metadata()));
  const width = Math.max(...metas.map((meta) => meta.width ?? 1));
  const height = Math.max(...metas.map((meta) => meta.height ?? 1));
  return sharp({ create: { width: width * 2, height: height * 2, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite([
      { input: panels[0], left: 0, top: 0 },
      { input: panels[1], left: width, top: 0 },
      { input: panels[2], left: 0, top: height },
      { input: panels[3], left: width, top: height },
    ])
    .jpeg({ quality: 70 })
    .toBuffer();
}

export async function reduceForOrient(jpeg: Buffer): Promise<Buffer> {
  return sharp(jpeg)
    .resize({ width: 900, height: 900, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 60 })
    .toBuffer();
}

export async function splitSpread(jpeg: Buffer): Promise<{ left: Buffer; right: Buffer }> {
  const meta = await sharp(jpeg).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const overlap = Math.round(width * 0.06);
  const mid = Math.round(width / 2);
  const leftWidth = Math.min(width, mid + overlap);
  const rightLeft = Math.max(0, mid - overlap);
  const left = await sharp(jpeg).extract({ left: 0, top: 0, width: leftWidth, height }).jpeg({ quality: 85 }).toBuffer();
  const right = await sharp(jpeg).extract({ left: rightLeft, top: 0, width: width - rightLeft, height }).jpeg({ quality: 85 }).toBuffer();
  return { left, right };
}

export async function halfPage(jpeg: Buffer, side: "left" | "right" | "full" = "full"): Promise<Buffer> {
  if (side === "full") return cropEnlarge(jpeg, { x: 0, y: 0, w: 1, h: 1 });
  const split = await splitSpread(jpeg);
  return cropEnlarge(side === "left" ? split.left : split.right, { x: 0, y: 0, w: 1, h: 1 });
}

export async function cropEnlarge(
  jpeg: Buffer,
  box?: { x: number; y: number; w: number; h: number } | null,
): Promise<Buffer> {
  const image = sharp(jpeg);
  const meta = await image.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (!width || !height) return jpeg;
  const pad = 0.07;
  const x = Math.max(0, Math.min(1, (box?.x ?? 0) - pad));
  const y = Math.max(0, Math.min(1, (box?.y ?? 0) - pad));
  const w = Math.max(0.12, Math.min(1 - x, (box?.w ?? 1) + pad * 2));
  const h = Math.max(0.08, Math.min(1 - y, (box?.h ?? 1) + pad * 2));
  const left = Math.round(x * width);
  const top = Math.round(y * height);
  const cropWidth = Math.max(1, Math.min(width - left, Math.round(w * width)));
  const cropHeight = Math.max(1, Math.min(height - top, Math.round(h * height)));
  const cropped = await sharp(jpeg)
    .extract({ left, top, width: cropWidth, height: cropHeight })
    .jpeg({ quality: 88 })
    .toBuffer();
  if (!box || (box.w >= 0.98 && box.h >= 0.98)) {
    return sharp(cropped).resize({ width: Math.min(1800, cropWidth * 2), withoutEnlargement: false }).jpeg({ quality: 88 }).toBuffer();
  }
  const markLeft = Math.max(0, Math.round(box.x * width) - left);
  const markTop = Math.max(0, Math.round(box.y * height) - top);
  const markWidth = Math.max(2, Math.min(cropWidth - markLeft, Math.round(box.w * width)));
  const markHeight = Math.max(2, Math.min(cropHeight - markTop, Math.round(box.h * height)));
  const highlight = Buffer.from(`<svg width="${cropWidth}" height="${cropHeight}"><rect x="${markLeft}" y="${markTop}" width="${markWidth}" height="${markHeight}" fill="none" stroke="#d21f1f" stroke-width="4"/></svg>`);
  return sharp(cropped)
    .composite([{ input: highlight, left: 0, top: 0 }])
    .resize({ width: Math.min(1800, cropWidth * 2), withoutEnlargement: false })
    .jpeg({ quality: 88 })
    .toBuffer();
}

export async function renderCloseup(jpeg: Buffer, box: { x: number; y: number; w: number; h: number } | null, turn: 0 | 90 | 180 | 270): Promise<Buffer> {
  const cropped = await cropEnlarge(jpeg, box ?? { x: 0, y: 0, w: 1, h: 1 });
  return turn ? rotateJpeg(cropped, turn) : cropped;
}

export function defaultCriticalBoxes(): { field: string; x: number; y: number; w: number; h: number }[] {
  return [
    { field: "identity", x: 0, y: 0, w: 1, h: 0.42 },
    { field: "rabies", x: 0, y: 0.28, w: 1, h: 0.44 },
    { field: "parasites", x: 0, y: 0.58, w: 1, h: 0.42 },
  ];
}

export async function shrinkForModel(jpeg: Buffer): Promise<Buffer> {
  const meta = await sharp(jpeg).metadata();
  const longEdge = Math.max(meta.width ?? 0, meta.height ?? 0);
  if (jpeg.length <= 1_200_000 && longEdge <= 1600) return jpeg;
  return sharp(jpeg)
    .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 78 })
    .toBuffer();
}
