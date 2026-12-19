import type { FileContentType } from "../../db/files-schema";

// Magic-byte allowlist for private uploads (docs/spec/08 §Upload). The detected
// signature, never the client `Content-Type` header, decides the stored and
// served content type. Active or container formats (SVG, HTML, ZIP-based
// office files, archives) have no entry and are rejected.

interface FileSignature {
  contentType: FileContentType;
  /** Lowercase filename extensions allowed for this type. */
  extensions: readonly string[];
  /** Leading bytes; `null` matches any byte at that offset. */
  pattern: readonly (number | null)[];
}

const ascii = (text: string): number[] => [...text].map((char) => char.charCodeAt(0));

const FILE_SIGNATURES: readonly FileSignature[] = [
  { contentType: "application/pdf", extensions: ["pdf"], pattern: ascii("%PDF-") },
  {
    contentType: "image/png",
    extensions: ["png"],
    pattern: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  },
  { contentType: "image/jpeg", extensions: ["jpg", "jpeg"], pattern: [0xff, 0xd8, 0xff] },
  {
    contentType: "image/webp",
    extensions: ["webp"],
    pattern: [...ascii("RIFF"), null, null, null, null, ...ascii("WEBP")],
  },
];

/** Bytes the upload stream collects before it runs the signature check. */
export const FILE_SIGNATURE_PREFIX_BYTES = Math.max(
  ...FILE_SIGNATURES.map((signature) => signature.pattern.length),
);

export interface DetectedFileType {
  contentType: FileContentType;
  extensions: readonly string[];
}

/** Allowlisted type whose signature starts `prefix`, else `null`. */
export function detectFileType(prefix: Uint8Array): DetectedFileType | null {
  for (const { contentType, extensions, pattern } of FILE_SIGNATURES) {
    if (
      prefix.length >= pattern.length &&
      pattern.every((byte, offset) => byte === null || prefix[offset] === byte)
    ) {
      return { contentType, extensions };
    }
  }
  return null;
}

/** Lowercase extension after the last dot, or `""` when there is none. */
export function filenameExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
}

/** Allowlisted type the filename extension claims, checked before any byte is read. */
export function detectFileTypeByExtension(filename: string): DetectedFileType | null {
  const extension = filenameExtension(filename);
  const signature = FILE_SIGNATURES.find(({ extensions }) => extensions.includes(extension));
  return signature ? { contentType: signature.contentType, extensions: signature.extensions } : null;
}

/**
 * A downloaded file opens by its filename extension on the user's machine, so
 * the extension must belong to the detected type (a PNG named `.html` is refused).
 */
export function extensionMatchesType(filename: string, type: DetectedFileType): boolean {
  return type.extensions.includes(filenameExtension(filename));
}
