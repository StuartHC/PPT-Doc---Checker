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

async function renderPdf(bytes: Buffer): Promise<RenderedPage[]> {
  const mupdf = await import("mupdf");
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  const count = doc.countPages();
  if (count > MAX_PAGES) {
    throw new Error(`This PDF has ${count} pages. Split it so each upload has at most ${MAX_PAGES} pages.`);
  }
  const pages: RenderedPage[] = [];
  for (let index = 0; index < count; index++) {
    const page = doc.loadPage(index);
    const bounds = page.getBounds();
    const width = Math.max(1, bounds[2] - bounds[0]);
    const height = Math.max(1, bounds[3] - bounds[1]);
    const scale = Math.min(2.4, MAX_EDGE / Math.max(width, height));
    const pixmap = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
    const png = Buffer.from(pixmap.asPNG());
    const jpeg = await sharp(png).jpeg({ quality: 85 }).toBuffer();
    const textLayer = page.toStructuredText("preserve-whitespace").asText().replace(/[ \t]+\n/g, "\n").trim();
    pages.push({
      pageNumber: index + 1,
      jpeg,
      width: pixmap.getWidth(),
      height: pixmap.getHeight(),
      textLayer,
    });
  }
  return pages;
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
