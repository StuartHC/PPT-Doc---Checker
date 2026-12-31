import { createWorker, type Worker } from "tesseract.js";
import { rotateJpeg } from "./pages";
import sharp from "sharp";

export type Rotation = 0 | 90 | 180 | 270;

const ORIENT_TIMEOUT_MS = 8_000;
const ORIENT_MAX_EDGE = 1600;

let orientChain: Promise<unknown> = Promise.resolve();

function withOrientLock<T>(work: () => Promise<T>): Promise<T> {
  const run = orientChain.then(work, work);
  orientChain = run.then(() => undefined, () => undefined);
  return run;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Orientation detection timed out.")), ms);
    work.then((value) => {
      clearTimeout(timer);
      resolve(value);
    }, (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

export function usableTextLayer(textLayer: string | null | undefined): boolean {
  return (textLayer ?? "").replace(/[^A-Za-z]/g, "").length >= 40;
}

export async function reduceForOrient(jpeg: Buffer): Promise<Buffer> {
  return sharp(jpeg)
    .resize({ width: ORIENT_MAX_EDGE, height: ORIENT_MAX_EDGE, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 65 })
    .toBuffer();
}

async function detectRotation(jpeg: Buffer): Promise<{ rotateNeeded: Rotation; confidence: number }> {
  let worker: Worker | null = null;
  try {
    const reduced = await reduceForOrient(jpeg);
    worker = await createWorker("osd", 1, {
      legacyCore: true,
      legacyLang: true,
      cachePath: "/tmp/tesseract-cache",
    });
    const { data } = await worker.detect(reduced);
    const degrees = data.orientation_degrees;
    const rotateNeeded: Rotation = degrees === 90 || degrees === 180 || degrees === 270 ? degrees : 0;
    return { rotateNeeded, confidence: Number(data.orientation_confidence ?? 0) };
  } finally {
    if (worker) await worker.terminate().catch(() => undefined);
  }
}

export async function chooseRotation(jpeg: Buffer, textLayer?: string | null): Promise<{ rotateNeeded: Rotation; note: string | null }> {
  if (usableTextLayer(textLayer)) return { rotateNeeded: 0, note: null };
  try {
    const detected = await withOrientLock(() => withTimeout(detectRotation(jpeg), ORIENT_TIMEOUT_MS));
    if (detected.rotateNeeded === 0) return { rotateNeeded: 0, note: null };
    if (detected.confidence < 1.5) return { rotateNeeded: 0, note: "Orientation was not confident, so the page was left unrotated." };
    return { rotateNeeded: detected.rotateNeeded, note: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Orientation detection failed.";
    return { rotateNeeded: 0, note: `${message} The page was left unrotated.` };
  }
}

export async function looksLikeSpread(jpeg: Buffer): Promise<boolean> {
  const meta = await sharp(jpeg).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  return width > 0 && height > 0 && width / height >= 1.25;
}

export async function makeUpright(jpeg: Buffer, textLayer?: string | null): Promise<{ jpeg: Buffer; rotateNeeded: Rotation; spread: boolean; note: string | null }> {
  const chosen = await chooseRotation(jpeg, textLayer);
  const upright = chosen.rotateNeeded ? await rotateJpeg(jpeg, chosen.rotateNeeded) : jpeg;
  return { jpeg: upright, rotateNeeded: chosen.rotateNeeded, spread: await looksLikeSpread(upright), note: chosen.note };
}
