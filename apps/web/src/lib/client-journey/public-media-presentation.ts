import type { FileContentType } from "../../db/files-schema";

// How a public deliverable file reaches the browser (TASK-102, `B04-L1-07`):
// images render in the page, a pdf always downloads. The file name is built
// from the published title, because the stored `original_filename` is
// internal wording that no `/p/*` byte or header may carry.

export interface PublicMediaPresentation {
  readonly disposition: "inline" | "attachment";
  readonly fileName: string;
}

const PUBLIC_MEDIA_TYPES: Readonly<
  Record<FileContentType, { readonly disposition: "inline" | "attachment"; readonly extension: string }>
> = {
  "image/png": { disposition: "inline", extension: "png" },
  "image/jpeg": { disposition: "inline", extension: "jpg" },
  "image/webp": { disposition: "inline", extension: "webp" },
  "application/pdf": { disposition: "attachment", extension: "pdf" },
};

/** Control, format (bidi, zero-width) and lone surrogate characters, line separators and path or shell separators. */
const UNSAFE_FILE_NAME_CHARACTERS = /[\p{C}\p{Zl}\p{Zp}/\\:*?"<>|]+/gu;

export function publicMediaPresentation(contentType: FileContentType, title: string): PublicMediaPresentation {
  const { disposition, extension } = PUBLIC_MEDIA_TYPES[contentType];
  const base = title
    .replace(UNSAFE_FILE_NAME_CHARACTERS, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  return { disposition, fileName: `${base === "" ? "deliverable" : base}.${extension}` };
}
