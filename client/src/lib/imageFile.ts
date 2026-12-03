export const SUPPORTED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
export type SupportedImageType = (typeof SUPPORTED_IMAGE_TYPES)[number];
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const EXTENSION_TYPES: Record<string, SupportedImageType> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

/**
 * Some Android document providers hand the WebView a File with an empty MIME
 * type. Fall back to the file extension before rejecting the image.
 */
export function resolveImageType(file: Pick<File, "name" | "type">): SupportedImageType | null {
  if ((SUPPORTED_IMAGE_TYPES as readonly string[]).includes(file.type)) return file.type as SupportedImageType;
  if (file.type) return null;
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  return EXTENSION_TYPES[extension] ?? null;
}

export type ImageReadErrorKind = "unreadable" | "unsupported" | "too-large";

export class ImageReadError extends Error {
  constructor(readonly kind: ImageReadErrorKind, cause?: unknown) {
    super(kind);
    this.name = "ImageReadError";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

export type ReadImage = { bytes: Uint8Array; contentType: SupportedImageType; fileName: string };

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Reads a picked image into memory.
 *
 * Call this as the very first await of the input's change handler. On Android,
 * a File obtained from the system picker (especially cloud-backed Google Photos
 * or Drive items) can stop being readable later, and Chromium then throws
 * `NotReadableError` ("The requested file could not be read…"). Reading the
 * bytes immediately, with one retry, avoids that window; a remaining failure is
 * reported as `ImageReadError("unreadable")` so the UI can show a clear message
 * instead of the raw browser text.
 */
export async function readImageFile(file: File, retryDelayMs = 250): Promise<ReadImage> {
  const contentType = resolveImageType(file);
  if (!contentType) throw new ImageReadError("unsupported");
  if (file.size > MAX_IMAGE_BYTES) throw new ImageReadError("too-large");
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length === 0) throw new Error("empty file");
      if (bytes.length > MAX_IMAGE_BYTES) throw new ImageReadError("too-large");
      return { bytes, contentType, fileName: file.name || `image.${contentType.split("/")[1]}` };
    } catch (error) {
      if (error instanceof ImageReadError) throw error;
      lastError = error;
      if (attempt === 0) await wait(retryDelayMs);
    }
  }
  throw new ImageReadError("unreadable", lastError);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}
