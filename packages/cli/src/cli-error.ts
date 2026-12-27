// The stable exit codes of `dotteam` (AC-INT-08, `B05-L1-09`) and the one
// error type that ends a command. A message is fixed text or text from the
// API: it never repeats an argument, an environment value or a URL.

export const EXIT = {
  ok: 0,
  /** Network failure, timeout, interruption, rate limit, server error or an unreadable answer. */
  transient: 1,
  /** Wrong arguments or settings, or a request the server found invalid. */
  usage: 2,
  /** Missing, refused or insufficient token. */
  auth: 3,
  /** Absent or hidden record, or a version or idempotency conflict. */
  conflict: 4,
} as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export class CliError extends Error {
  readonly exitCode: ExitCode;
  /** A sent request may have taken effect although no usable answer arrived. */
  readonly outcomeUnknown: boolean;

  constructor(exitCode: ExitCode, message: string, outcomeUnknown = false) {
    super(message);
    this.exitCode = exitCode;
    this.outcomeUnknown = outcomeUnknown;
  }
}
