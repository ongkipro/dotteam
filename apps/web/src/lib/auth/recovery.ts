import type { MutationTransport } from "../../db/guarded-mutation-batch";

/**
 * Owner-issued account recovery (TASK-008, DEC-032): the Better Auth reset
 * flow creates the random, single-use reset token (stored hashed through
 * `verification.storeIdentifier: "hashed"`, TTL 60 minutes) and the link is
 * handed over manually by the owner. There is no email provider: Better Auth's
 * `sendResetPassword` callback only captures the token for the owner-side
 * issue endpoint that armed the hand-off, and drops it otherwise.
 */

export const RECOVERY_AUDIT_ACTIONS = {
  issued: "identity.recovery_issued",
  used: "identity.recovery_used",
} as const;

/** SPA path that reads the token from the URL fragment (Batch 01 screen). */
export const RECOVERY_PAGE_PATH = "/reset-password" as const;

/**
 * Hand-off URL for the recipient. The token travels in the fragment, which
 * browsers never send to the server, so it stays out of request logs; the page
 * posts it to `/api/auth/reset-password`.
 */
export function recoveryHandOffUrl(origin: string, token: string): string {
  return `${origin}${RECOVERY_PAGE_PATH}#token=${encodeURIComponent(token)}`;
}

export interface ResetPasswordDelivery {
  user: { id: string };
  token: string;
}

/**
 * Per-Better-Auth-instance capture slot between the owner issue endpoint and
 * `sendResetPassword`. `createAuth` builds one instance per request, so the
 * slot never spans requests.
 */
export interface RecoveryHandOff {
  arm(userId: string): void;
  /** `sendResetPassword` implementation: synchronous, delivers nothing. */
  deliver(delivery: ResetPasswordDelivery): Promise<void>;
  /** Returns the captured token for the armed user and disarms the slot. */
  take(): string | null;
}

export function createRecoveryHandOff(): RecoveryHandOff {
  let armedUserId: string | null = null;
  let capturedToken: string | null = null;
  return {
    arm(userId) {
      armedUserId = userId;
      capturedToken = null;
    },
    deliver({ user, token }) {
      // Runs before Better Auth's first await, even when it is scheduled as a
      // background task, so the issue endpoint sees the token on return.
      if (armedUserId !== null && user.id === armedUserId) {
        capturedToken = token;
      }
      return Promise.resolve();
    },
    take() {
      const token = capturedToken;
      armedUserId = null;
      capturedToken = null;
      return token;
    },
  };
}

export interface RecoveryAuditInput {
  actorUserId: string;
  targetUserId: string;
  transport: MutationTransport;
  action: (typeof RECOVERY_AUDIT_ACTIONS)[keyof typeof RECOVERY_AUDIT_ACTIONS];
}

/** Writes one recovery `audit_event`; never stores the token or the link. */
export async function recordRecoveryAudit(
  d1: D1Database,
  input: RecoveryAuditInput,
): Promise<void> {
  const result = await d1
    .prepare(
      `INSERT INTO audit_event
         (id, actor_id, transport, action, resource_type, resource_id,
          resource_version, mutation_id, payload_json)
       VALUES (?1, ?2, ?3, ?4, 'user', ?5, 1, ?6, json_object('userId', ?5))`,
    )
    .bind(
      crypto.randomUUID(),
      input.actorUserId,
      input.transport,
      input.action,
      input.targetUserId,
      crypto.randomUUID(),
    )
    .run();
  if (result.meta.changes !== 1) {
    throw new Error("recovery audit event was not written");
  }
}
