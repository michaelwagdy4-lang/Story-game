import type { ReadImage } from "./imageFile";

/**
 * Prepares a picked image for upload without cropping it.
 *
 * Phone photos are often 4000+ px and several megabytes. Sent as base64 inside
 * one API request, such a file can exceed the Worker's limits, and the
 * platform then answers with an HTML error page — which the app showed as
 * "Unexpected token '<' … is not valid JSON". Images larger than the game can
 * use are re-encoded here at most `MAX_EDGE` px on the longest side, keeping
 * the whole picture and its aspect ratio. Small images and GIFs (which may be
 * animated) are uploaded unchanged.
 */
export const MAX_EDGE = 2560;
const REENCODE_ABOVE_BYTES = 1.5 * 1024 * 1024;

export type PreparedImage = ReadImage & { width?: number; height?: number; resized: boolean };

export function targetSize(width: number, height: number, maxEdge = MAX_EDGE) {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number) {
  return new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));
}

export async function prepareImageForUpload(image: ReadImage): Promise<PreparedImage> {
  if (image.contentType === "image/gif" || typeof createImageBitmap !== "function") {
    return { ...image, resized: false };
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([image.bytes as BlobPart], { type: image.contentType }));
  } catch {
    // The server validates the bytes again; let it decide.
    return { ...image, resized: false };
  }
  const { width, height } = bitmap;
  const size = targetSize(width, height);
  const needsWork = size.width !== width || image.bytes.length > REENCODE_ABOVE_BYTES;
  if (!needsWork) {
    bitmap.close();
    return { ...image, width, height, resized: false };
  }
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    return { ...image, width, height, resized: false };
  }
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close();

  // WebP keeps transparency and is small; browsers that cannot encode it
  // return PNG instead, so fall back to JPEG for photos.
  let blob = await canvasToBlob(canvas, "image/webp", 0.86);
  if (!blob || blob.type !== "image/webp") blob = await canvasToBlob(canvas, "image/jpeg", 0.88);
  if (!blob || (blob.size >= image.bytes.length && size.width === width)) {
    return { ...image, width, height, resized: false };
  }
  const contentType = blob.type === "image/webp" ? "image/webp" : "image/jpeg";
  const extension = contentType === "image/webp" ? "webp" : "jpg";
  const baseName = image.fileName.replace(/\.[^.]+$/, "") || "image";
  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    contentType,
    fileName: `${baseName}.${extension}`,
    width: size.width,
    height: size.height,
    resized: true,
  };
}

/**
 * The lobby's blurred picture, made from the original in the browser.
 *
 * The original is first shrunk to a few dozen pixels, which throws away its
 * detail for good (no un-blurring is possible from the result), then scaled up
 * smoothly with a blur so it reads as soft colour shapes. Returns null when the
 * browser cannot decode or encode the image; the lobby then shows a neutral
 * placeholder, never the original.
 */
export const BLUR_SAMPLE_EDGE = 24;
export const BLUR_OUTPUT_EDGE = 480;

export async function makeBlurredImage(image: ReadImage): Promise<ReadImage | null> {
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([image.bytes as BlobPart], { type: image.contentType }));
  } catch {
    return null;
  }
  const sample = targetSize(bitmap.width, bitmap.height, BLUR_SAMPLE_EDGE);
  const output = targetSize(bitmap.width, bitmap.height, BLUR_OUTPUT_EDGE);
  const small = document.createElement("canvas");
  small.width = sample.width;
  small.height = sample.height;
  const smallContext = small.getContext("2d");
  const canvas = document.createElement("canvas");
  canvas.width = output.width;
  canvas.height = output.height;
  const context = canvas.getContext("2d");
  if (!smallContext || !context) {
    bitmap.close();
    return null;
  }
  smallContext.imageSmoothingQuality = "high";
  smallContext.drawImage(bitmap, 0, 0, sample.width, sample.height);
  bitmap.close();
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  // Where supported, a blur pass smooths the enlarged pixels further; the
  // shrinking above already removed the detail either way.
  if ("filter" in context) context.filter = `blur(${Math.round(BLUR_OUTPUT_EDGE / 60)}px)`;
  context.drawImage(small, 0, 0, output.width, output.height);
  const blob = await canvasToBlob(canvas, "image/jpeg", 0.8);
  if (!blob || blob.type !== "image/jpeg") return null;
  const baseName = image.fileName.replace(/\.[^.]+$/, "") || "image";
  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    contentType: "image/jpeg",
    fileName: `${baseName}-blurred.jpg`,
  };
}

/** True when an API failure was a non-JSON (HTML) error page from the platform. */
export function isNonJsonServerError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /Unexpected token|is not valid JSON|<!DOCTYPE/i.test(message);
}
