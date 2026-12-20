import type { FileContentType, UploadFailureReason } from "../../db/files-schema";
import {
  detectFileType,
  extensionMatchesType,
  FILE_SIGNATURE_PREFIX_BYTES,
  type DetectedFileType,
} from "./file-signature";

// Streaming upload into private R2 (docs/spec/10 §Security and resilience):
// request body → source tracker → validation TransformStream (byte count and
// cap, first-bytes signature, SHA-256 via `crypto.DigestStream`) →
// `FixedLengthStream(declared size)` → `R2Bucket.put`. Only the signature
// prefix (at most `FILE_SIGNATURE_PREFIX_BYTES` plus the chunk that crosses
// it) and then the latest chunk are ever held back; the body is never
// buffered whole.

/** Largest accepted upload: 25 MiB, below the Workers request body limit. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export type UploadStreamFailureReason = Exclude<UploadFailureReason, "ATTACH_REJECTED">;

export interface ValidatedUpload {
  contentType: FileContentType;
  byteSize: number;
  /** Lowercase hex SHA-256 of exactly the bytes written to R2. */
  sha256: string;
}

export type UploadStreamOutcome =
  | { ok: true; upload: ValidatedUpload }
  | { ok: false; reason: UploadStreamFailureReason };

export interface UploadValidationOptions {
  declaredByteSize: number;
  maxBytes: number;
  filename: string;
}

export interface UploadValidationStream {
  stream: TransformStream<Uint8Array, Uint8Array>;
  /** First rejection the stream raised, if any. */
  readonly failure: UploadStreamFailureReason | null;
  /** Set once the whole body passed validation and was forwarded. */
  readonly result: ValidatedUpload | null;
}

class UploadRejectedError extends Error {
  constructor(readonly reason: UploadStreamFailureReason) {
    super(`upload rejected: ${reason}`);
    this.name = "UploadRejectedError";
  }
}

/** Copies at most the first `length` bytes of `chunks` into one buffer. */
function concatPrefix(chunks: readonly Uint8Array[], length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    if (offset >= length) break;
    const part = chunk.subarray(0, length - offset);
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Counting validation stream. Rejects (errors the stream, so nothing more
 * reaches R2) as soon as the running byte count passes the cap or the
 * declared length, when the first bytes match no allowlisted signature, or
 * when the filename extension does not belong to the detected type. At the
 * end it requires exactly the declared length and resolves the SHA-256.
 *
 * The latest chunk is always held back until the next one arrives or the
 * body ends, so the sink never receives the complete declared length before
 * the body has ended and passed every check. A rejected upload therefore
 * never completes the `FixedLengthStream`, and its put cannot commit.
 */
export function createUploadValidationStream({
  declaredByteSize,
  maxBytes,
  filename,
}: UploadValidationOptions): UploadValidationStream {
  let received = 0;
  // Not yet forwarded: the signature prefix until it is checked, then only
  // the latest chunk.
  let held: Uint8Array[] = [];
  let detected: DetectedFileType | null = null;
  let failure: UploadStreamFailureReason | null = null;
  let result: ValidatedUpload | null = null;
  const digest = new crypto.DigestStream("SHA-256");
  const digestWriter = digest.getWriter();
  // Aborting the writer on rejection also rejects `digest`; nothing awaits it then.
  const sha256Digest = digest.digest;
  sha256Digest.catch(() => undefined);

  function reject(reason: UploadStreamFailureReason): UploadRejectedError {
    failure ??= reason;
    digestWriter.abort(reason).catch(() => undefined);
    return new UploadRejectedError(reason);
  }

  /** Forwards every held chunk, or all but the latest one when `keepLatest`. */
  async function forwardHeld(
    controller: TransformStreamDefaultController<Uint8Array>,
    keepLatest: boolean,
  ): Promise<void> {
    const ready = keepLatest ? held.slice(0, -1) : held;
    held = keepLatest ? held.slice(-1) : [];
    for (const chunk of ready) {
      await digestWriter.write(chunk);
      controller.enqueue(chunk);
    }
  }

  /** Runs once, while every received byte is still held. */
  function checkSignature(): DetectedFileType {
    const type = detectFileType(
      concatPrefix(held, Math.min(received, FILE_SIGNATURE_PREFIX_BYTES)),
    );
    if (!type) {
      throw reject("SIGNATURE_REJECTED");
    }
    if (!extensionMatchesType(filename, type)) {
      throw reject("TYPE_MISMATCH");
    }
    return type;
  }

  const stream = new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      if (chunk.byteLength === 0) {
        return;
      }
      received += chunk.byteLength;
      if (received > maxBytes) {
        throw reject("SIZE_LIMIT_EXCEEDED");
      }
      if (received > declaredByteSize) {
        throw reject("LENGTH_MISMATCH");
      }
      held.push(chunk);
      if (!detected) {
        if (received < FILE_SIGNATURE_PREFIX_BYTES) {
          return;
        }
        detected = checkSignature();
      }
      await forwardHeld(controller, true);
    },
    async flush(controller) {
      if (received !== declaredByteSize) {
        throw reject("LENGTH_MISMATCH");
      }
      // A body shorter than the signature prefix is checked here.
      detected ??= checkSignature();
      await forwardHeld(controller, false);
      await digestWriter.close();
      result = {
        contentType: detected.contentType,
        byteSize: received,
        sha256: toHex(await sha256Digest),
      };
    },
  });

  return {
    stream,
    get failure() {
      return failure;
    },
    get result() {
      return result;
    },
  };
}

/** Wraps `body` so a failing read (client disconnect, aborted body) is recorded. */
function trackSourceErrors(body: ReadableStream<Uint8Array>): {
  stream: ReadableStream<Uint8Array>;
  readonly failed: boolean;
} {
  const reader = body.getReader();
  let failed = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let read: ReadableStreamReadResult<Uint8Array>;
      try {
        read = await reader.read();
      } catch (error) {
        failed = true;
        controller.error(error);
        return;
      }
      if (read.done) {
        controller.close();
      } else {
        controller.enqueue(read.value);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return {
    stream,
    get failed() {
      return failed;
    },
  };
}

export type UploadDigestFailureReason = Extract<
  UploadStreamFailureReason,
  "SIZE_LIMIT_EXCEEDED" | "LENGTH_MISMATCH" | "UPLOAD_INTERRUPTED"
>;

export type UploadDigestOutcome =
  | { ok: true; byteSize: number; sha256: string }
  | { ok: false; reason: UploadDigestFailureReason };

/**
 * Hashes `body` without storing it (idempotent replay, TASK-042): counts the
 * bytes against the cap and the declared length and feeds each chunk to
 * `crypto.DigestStream` as it arrives, so the body is never buffered whole.
 * No signature check: only a body whose digest equals a committed upload's
 * replays, and that upload already passed every check.
 */
export async function digestUploadBody(
  body: ReadableStream<Uint8Array>,
  declaredByteSize: number,
): Promise<UploadDigestOutcome> {
  const reader = body.getReader();
  const digest = new crypto.DigestStream("SHA-256");
  const digestWriter = digest.getWriter();
  const sha256Digest = digest.digest;
  sha256Digest.catch(() => undefined);
  let received = 0;

  const fail = (reason: UploadDigestFailureReason): UploadDigestOutcome => {
    reader.cancel(reason).catch(() => undefined);
    digestWriter.abort(reason).catch(() => undefined);
    return { ok: false, reason };
  };

  for (;;) {
    let read: ReadableStreamReadResult<Uint8Array>;
    try {
      read = await reader.read();
    } catch {
      return fail("UPLOAD_INTERRUPTED");
    }
    if (read.done) {
      break;
    }
    received += read.value.byteLength;
    if (received > MAX_UPLOAD_BYTES) {
      return fail("SIZE_LIMIT_EXCEEDED");
    }
    if (received > declaredByteSize) {
      return fail("LENGTH_MISMATCH");
    }
    if (read.value.byteLength > 0) {
      await digestWriter.write(read.value);
    }
  }
  if (received !== declaredByteSize) {
    return fail("LENGTH_MISMATCH");
  }
  await digestWriter.close();
  return { ok: true, byteSize: received, sha256: toHex(await sha256Digest) };
}

export interface WriteUploadInput {
  objectKey: string;
  body: ReadableStream<Uint8Array>;
  declaredByteSize: number;
  filename: string;
}

/**
 * Streams `body` into a new private object at `objectKey`. The put is
 * conditional on the key being absent (`etagDoesNotMatch: "*"`), so an
 * existing object is never overwritten. The object is deleted only when this
 * put fulfilled with an object (this request created it) and the upload still
 * failed. A rejected put never deletes: a failing stream rejects the put
 * before its condition reports an occupied key, so the key may hold an object
 * this request never wrote, and a rejected upload never completes the
 * `FixedLengthStream` (see `createUploadValidationStream`). Any object an
 * ambiguous storage failure leaves stays recorded on the D1 reservation for
 * the 24 h cleanup (DEC-027).
 */
export async function writeUploadToBucket(
  bucket: R2Bucket,
  { objectKey, body, declaredByteSize, filename }: WriteUploadInput,
): Promise<UploadStreamOutcome> {
  const source = trackSourceErrors(body);
  const validation = createUploadValidationStream({
    declaredByteSize,
    maxBytes: MAX_UPLOAD_BYTES,
    filename,
  });
  const fixedLength = new FixedLengthStream(declaredByteSize);
  const abortPipe = new AbortController();

  const piped = source.stream
    .pipeThrough(validation.stream)
    .pipeTo(fixedLength.writable, { signal: abortPipe.signal });
  const stored = bucket.put(objectKey, fixedLength.readable, {
    onlyIf: { etagDoesNotMatch: "*" },
  });
  // A refused or failed put stops reading, so release the request body too.
  stored.then(
    (object) => {
      if (!object) abortPipe.abort();
    },
    () => abortPipe.abort(),
  );

  const [pipeResult, putResult] = await Promise.allSettled([piped, stored]);

  if (putResult.status === "fulfilled" && putResult.value === null) {
    // The key already holds an object this request did not write: never touch it.
    return { ok: false, reason: "OBJECT_KEY_TAKEN" };
  }
  let outcome: UploadStreamOutcome;
  if (validation.failure) {
    outcome = { ok: false, reason: validation.failure };
  } else if (source.failed) {
    outcome = { ok: false, reason: "UPLOAD_INTERRUPTED" };
  } else if (
    pipeResult.status === "rejected" ||
    putResult.status === "rejected" ||
    !validation.result
  ) {
    outcome = { ok: false, reason: "STORAGE_FAILED" };
  } else {
    return { ok: true, upload: validation.result };
  }

  if (putResult.status === "fulfilled") {
    // Fulfilled with an object: this request created it, so remove it.
    await bucket.delete(objectKey).catch((error: unknown) => {
      console.error(
        "rejected upload object not deleted; left for 24 h cleanup",
        error instanceof Error ? error.message : "unknown error",
      );
    });
  }
  return outcome;
}
