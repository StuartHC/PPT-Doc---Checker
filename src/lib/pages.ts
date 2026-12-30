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

export async function shrinkForModel(jpeg: Buffer): Promise<Buffer> {
  if (jpeg.length <= 3_500_000) return jpeg;
  return sharp(jpeg)
    .resize({ width: 1800, height: 1800, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer();
}
