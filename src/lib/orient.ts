import { createWorker, type Worker } from "tesseract.js";
import { rotateJpeg } from "./pages";
import sharp from "sharp";

export type Rotation = 0 | 90 | 180 | 270;

let workerPromise: Promise<Worker> | null = null;

async function osdWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker("osd", 1, {
      legacyCore: true,
      legacyLang: true,
      cachePath: "/tmp/tesseract-cache",
    });
  }
  return workerPromise;
}

export async function closeOrientWorker(): Promise<void> {
  if (!workerPromise) return;
  const worker = await workerPromise;
  workerPromise = null;
  await worker.terminate();
}

export function usableTextLayer(textLayer: string | null | undefined): boolean {
  return (textLayer ?? "").replace(/[^A-Za-z]/g, "").length >= 40;
}

export async function detectRotation(jpeg: Buffer): Promise<{ rotateNeeded: Rotation; confidence: number }> {
  try {
    const worker = await osdWorker();
    const { data } = await worker.detect(jpeg);
    const degrees = data.orientation_degrees;
    const rotateNeeded: Rotation = degrees === 90 || degrees === 180 || degrees === 270 ? degrees : 0;
    return { rotateNeeded, confidence: Number(data.orientation_confidence ?? 0) };
  } catch {
    return { rotateNeeded: 0, confidence: 0 };
  } finally {
    await closeOrientWorker();
  }
}

export async function chooseRotation(jpeg: Buffer, textLayer?: string | null): Promise<Rotation> {
  if (usableTextLayer(textLayer)) return 0;
  const detected = await detectRotation(jpeg);
  if (detected.rotateNeeded === 0) return 0;
  if (detected.confidence < 2) return 0;
  return detected.rotateNeeded;
}

export async function looksLikeSpread(jpeg: Buffer): Promise<boolean> {
  const meta = await sharp(jpeg).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  return width > 0 && height > 0 && width / height >= 1.25;
}

export async function makeUpright(jpeg: Buffer, textLayer?: string | null): Promise<{ jpeg: Buffer; rotateNeeded: Rotation; spread: boolean }> {
  const rotateNeeded = await chooseRotation(jpeg, textLayer);
  const upright = rotateNeeded ? await rotateJpeg(jpeg, rotateNeeded) : jpeg;
  return { jpeg: upright, rotateNeeded, spread: await looksLikeSpread(upright) };
}
