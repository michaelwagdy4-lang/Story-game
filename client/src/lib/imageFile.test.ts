import { describe, expect, it } from "vitest";
import { bytesToBase64, ImageReadError, MAX_IMAGE_BYTES, readImageFile, resolveImageType } from "./imageFile";

function fakeFile(opts: { name?: string; type?: string; size?: number; read: () => Promise<ArrayBuffer> }) {
  return { name: opts.name ?? "a.png", type: opts.type ?? "image/png", size: opts.size ?? 3, arrayBuffer: opts.read } as unknown as File;
}

describe("imageFile", () => {
  it("resolves the type from the extension when Android gives no MIME type", () => {
    expect(resolveImageType({ name: "photo.JPG", type: "" })).toBe("image/jpeg");
    expect(resolveImageType({ name: "doc.pdf", type: "" })).toBeNull();
    expect(resolveImageType({ name: "x.png", type: "application/pdf" })).toBeNull();
  });

  it("reads the bytes", async () => {
    const image = await readImageFile(fakeFile({ read: async () => new Uint8Array([1, 2, 3]).buffer }));
    expect(Array.from(image.bytes)).toEqual([1, 2, 3]);
    expect(image.contentType).toBe("image/png");
  });

  it("retries once after a NotReadableError, then succeeds", async () => {
    let calls = 0;
    const image = await readImageFile(
      fakeFile({
        read: async () => {
          calls += 1;
          if (calls === 1) throw new DOMException("The requested file could not be read", "NotReadableError");
          return new Uint8Array([9]).buffer;
        },
      }),
      0,
    );
    expect(calls).toBe(2);
    expect(Array.from(image.bytes)).toEqual([9]);
  });

  it("reports a persistent read failure as unreadable instead of the raw browser text", async () => {
    const failing = fakeFile({ read: async () => { throw new DOMException("The requested file could not be read", "NotReadableError"); } });
    await expect(readImageFile(failing, 0)).rejects.toMatchObject({ name: "ImageReadError", kind: "unreadable" });
  });

  it("rejects unsupported and oversized files before reading", async () => {
    const read = async () => { throw new Error("should not read"); };
    await expect(readImageFile(fakeFile({ type: "image/svg+xml", read }))).rejects.toBeInstanceOf(ImageReadError);
    await expect(readImageFile(fakeFile({ size: MAX_IMAGE_BYTES + 1, read }))).rejects.toMatchObject({ kind: "too-large" });
  });

  it("encodes base64", () => {
    expect(bytesToBase64(new Uint8Array([104, 105]))).toBe("aGk=");
  });
});
