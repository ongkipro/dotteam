import {
  forbidden,
  isNonEmptyReason,
  ok,
  transitionRejected,
  validationFailed,
  type DomainResult,
} from "../result/index";
import { authorizeLeaderApproval, isLeader, requireLeader, ROLE_LABELS, type Actor } from "../roles/index";
import { addCalendarDays, calendarDaysBetween, type CalendarDate, type Instant } from "../time/index";

// Physical assets, digital subscriptions and procurement (DEC-026).

export type PhysicalState = "active" | "maintenance" | "lost" | "retired";
export type CustodyState = "available" | "assigned";

export type CustodyEvent =
  | { readonly kind: "assigned"; readonly custodian_id: string; readonly at: Instant; readonly by: string }
  | { readonly kind: "returned"; readonly custodian_id: string; readonly condition: string; readonly at: Instant; readonly by: string }
  | { readonly kind: "return_acknowledged"; readonly custodian_id: string; readonly at: Instant; readonly by: string }
  | { readonly kind: "physical_state_changed"; readonly from: PhysicalState; readonly to: PhysicalState; readonly at: Instant; readonly by: string };

export interface PhysicalAsset {
  readonly id: string;
  readonly physical_state: PhysicalState;
  readonly custody_state: CustodyState;
  readonly custodian_id: string | null;
  /** Return recorded with inspected condition, awaiting `Acknowledge`. */
  readonly pending_return: { readonly condition: string; readonly at: Instant } | null;
  /** Append-only custody and condition history, kept after `Retired`. */
  readonly history: readonly CustodyEvent[];
}

/** Assigns an available, active asset. Overlapping custody is rejected. */
export function assignAsset(actor: Actor, asset: PhysicalAsset, custodian_id: string, at: Instant): DomainResult<PhysicalAsset> {
  if (!isLeader(actor)) {
    return forbidden(`${ROLE_LABELS[actor.role]} cannot assign assets.`);
  }
  if (asset.custody_state !== "available") {
    return transitionRejected("The asset is already assigned; Return, inspection and Acknowledge must restore Available first.");
  }
  if (asset.physical_state !== "active") {
    return transitionRejected(`A ${asset.physical_state} asset cannot be assigned.`);
  }
  return ok({
    ...asset,
    custody_state: "assigned",
    custodian_id,
    history: [...asset.history, { kind: "assigned", custodian_id, at, by: actor.id }],
  });
}

/** Records a return with the physical condition inspection; custody stays `Assigned` until acknowledged. */
export function recordAssetReturn(
  actor: Actor,
  asset: PhysicalAsset,
  inspection: { readonly condition: string; readonly at: Instant },
): DomainResult<PhysicalAsset> {
  if (asset.custody_state !== "assigned" || asset.custodian_id === null) {
    return transitionRejected("Only an assigned asset can be returned.");
  }
  if (!isLeader(actor) && actor.id !== asset.custodian_id) {
    return forbidden(`${ROLE_LABELS[actor.role]} can only return assets in their own custody.`);
  }
  if (asset.pending_return !== null) {
    return transitionRejected("A return is already awaiting acknowledgement.");
  }
  if (!isNonEmptyReason(inspection.condition)) {
    return validationFailed("A return requires a recorded physical condition inspection.");
  }
  const condition = inspection.condition.trim();
  return ok({
    ...asset,
    pending_return: { condition, at: inspection.at },
    history: [...asset.history, { kind: "returned", custodian_id: asset.custodian_id, condition, at: inspection.at, by: actor.id }],
  });
}

/** Receiver/admin acknowledgement restores `Available`; the returning custodian cannot self-acknowledge. */
export function acknowledgeAssetReturn(actor: Actor, asset: PhysicalAsset, at: Instant): DomainResult<PhysicalAsset> {
  const leader = requireLeader(actor, "acknowledge an asset return");
  if (!leader.ok) return leader;
  if (asset.pending_return === null || asset.custodian_id === null) {
    return transitionRejected("Acknowledge requires a recorded return with condition inspection.");
  }
  if (actor.id === asset.custodian_id) {
    return forbidden("The returning custodian cannot acknowledge their own return.");
  }
  return ok({
    ...asset,
    custody_state: "available",
    custodian_id: null,
    pending_return: null,
    history: [...asset.history, { kind: "return_acknowledged", custodian_id: asset.custodian_id, at, by: actor.id }],
  });
}

/** `Retired` is terminal; retiring requires the asset to be back in `Available` custody. */
export function changePhysicalState(actor: Actor, asset: PhysicalAsset, to: PhysicalState, at: Instant): DomainResult<PhysicalAsset> {
  const leader = requireLeader(actor, "change an asset's physical state");
  if (!leader.ok) return leader;
  if (asset.physical_state === "retired") {
    return transitionRejected("A retired asset cannot change state.");
  }
  if (asset.physical_state === to) {
    return transitionRejected(`The asset is already ${to}.`);
  }
  if (to === "retired" && asset.custody_state !== "available") {
    return transitionRejected("Return and acknowledge the asset before retiring it.");
  }
  return ok({
    ...asset,
    physical_state: to,
    history: [...asset.history, { kind: "physical_state_changed", from: asset.physical_state, to, at, by: actor.id }],
  });
}

// Digital subscriptions, licenses, hosting and domains.

export interface SeatUsage {
  readonly used_seats: number;
  readonly seat_capacity: number;
}

/** Adds seats while keeping `used_seats <= seat_capacity`. */
export function assignSubscriptionSeats(usage: SeatUsage, seats = 1): DomainResult<SeatUsage> {
  if (!Number.isSafeInteger(seats) || seats < 1) {
    return validationFailed("Seats to assign must be a positive whole number.");
  }
  if (usage.used_seats + seats > usage.seat_capacity) {
    return transitionRejected(`Seat capacity exceeded: ${usage.used_seats} of ${usage.seat_capacity} seats in use.`);
  }
  return ok({ ...usage, used_seats: usage.used_seats + seats });
}

// `vault_pointer_only`: store owner/email metadata and a password-vault
// reference only. Field names whose words name secret material are rejected.
const SECRET_FIELD_WORDS = new Set(["password", "passwd", "passphrase", "secret", "token", "apikey", "otp"]);
const SECRET_FIELD_WORD_PAIRS = new Set(["api key", "recovery code", "private key", "secret key", "access key"]);
// Plural pair words are singularized so `api_keys`/`apiKeys`/`recovery_codes` match the pairs above.
const SECRET_PAIR_PLURALS = new Map([
  ["keys", "key"],
  ["codes", "code"],
]);

function singularizeFieldWord(word: string): string {
  const pairSingular = SECRET_PAIR_PLURALS.get(word);
  if (pairSingular !== undefined) return pairSingular;
  return word.endsWith("s") && SECRET_FIELD_WORDS.has(word.slice(0, -1)) ? word.slice(0, -1) : word;
}

function isSecretFieldName(key: string): boolean {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0)
    .map(singularizeFieldWord);
  return words.some(
    (word, i) => SECRET_FIELD_WORDS.has(word) || SECRET_FIELD_WORD_PAIRS.has(`${word} ${words[i + 1] ?? ""}`),
  );
}

function findSecretField(record: unknown, path: string): string | null {
  if (record === null || typeof record !== "object") return null;
  for (const [key, value] of Object.entries(record)) {
    const field = path ? `${path}.${key}` : key;
    if (isSecretFieldName(key)) return field;
    const nested = findSecretField(value, field);
    if (nested !== null) return nested;
  }
  return null;
}

/** Rejects any subscription/asset record carrying secret-like fields (recursively). */
export function validateVaultPointerOnly<T extends object>(record: T): DomainResult<T> {
  const field = findSecretField(record, "");
  if (field !== null) {
    return validationFailed(`Field "${field}" looks like stored secret material; store a vault reference instead.`);
  }
  return ok(record);
}

export const RENEWAL_ALERT_OFFSETS = { "H-30": 30, "H-7": 7 } as const;
export type RenewalAlertCode = keyof typeof RENEWAL_ALERT_OFFSETS;

export interface RenewalInboxAlert {
  readonly kind: "inbox_renewal_alert";
  readonly code: RenewalAlertCode;
  readonly subscription_id: string;
  readonly renewal_date: CalendarDate;
  readonly trigger_date: CalendarDate;
  /** Stable key: one alert per subscription, renewal date and window. */
  readonly dedup_key: string;
}

/**
 * Inbox renewal alerts due on WIB date `today`: each window fires from
 * `renewal_date - N` through the renewal date. Alerts never create ledger
 * entries or purchases, whatever `auto_renew` says.
 */
export function computeRenewalAlerts(
  subscription: { readonly id: string; readonly renewal_date: CalendarDate; readonly auto_renew: boolean },
  today: CalendarDate,
): readonly RenewalInboxAlert[] {
  const daysLeft = calendarDaysBetween(today, subscription.renewal_date);
  if (daysLeft < 0) return [];
  return (Object.keys(RENEWAL_ALERT_OFFSETS) as RenewalAlertCode[])
    .filter((code) => daysLeft <= RENEWAL_ALERT_OFFSETS[code])
    .map((code) => ({
      kind: "inbox_renewal_alert",
      code,
      subscription_id: subscription.id,
      renewal_date: subscription.renewal_date,
      trigger_date: addCalendarDays(subscription.renewal_date, -RENEWAL_ALERT_OFFSETS[code]),
      dedup_key: `${subscription.id}:${subscription.renewal_date}:${code}`,
    }));
}

// Procurement: Requested → Approved → Ordered → Received / Canceled.

export type ProcurementStatus = "requested" | "approved" | "ordered" | "received" | "canceled";

export interface Procurement {
  readonly id: string;
  readonly status: ProcurementStatus;
  readonly requiresOwnerApproval: boolean;
  /** The asset created or linked on receipt; set exactly once. */
  readonly asset_id: string | null;
}

export function approveProcurement(actor: Actor, procurement: Procurement): DomainResult<Procurement> {
  const gate = authorizeLeaderApproval(actor, procurement.requiresOwnerApproval, "approve procurement");
  if (!gate.ok) return gate;
  if (procurement.status !== "requested") {
    return transitionRejected(`A ${procurement.status} procurement cannot be approved.`);
  }
  return ok({ ...procurement, status: "approved" });
}

export function orderProcurement(actor: Actor, procurement: Procurement): DomainResult<Procurement> {
  const leader = requireLeader(actor, "order procurement");
  if (!leader.ok) return leader;
  if (procurement.status !== "approved") {
    return transitionRejected(`A ${procurement.status} procurement cannot be ordered.`);
  }
  return ok({ ...procurement, status: "ordered" });
}

export function cancelProcurement(actor: Actor, procurement: Procurement, reason: string): DomainResult<Procurement> {
  const leader = requireLeader(actor, "cancel procurement");
  if (!leader.ok) return leader;
  if (procurement.status === "received" || procurement.status === "canceled") {
    return transitionRejected(`A ${procurement.status} procurement cannot be canceled.`);
  }
  if (!isNonEmptyReason(reason)) {
    return validationFailed("Canceling procurement requires a reason.");
  }
  return ok({ ...procurement, status: "canceled" });
}

export interface ProcurementReceipt {
  readonly procurement: Procurement;
  readonly asset_id: string;
  /** True only on the first receipt; retries return the same asset. */
  readonly asset_created: boolean;
}

/**
 * Marks an `Ordered` procurement `Received`, creating (`new_asset_id`) or
 * linking (`link_asset_id`) exactly one asset. A retry on a received
 * procurement returns the already linked asset and creates nothing.
 */
export function receiveProcurement(
  actor: Actor,
  procurement: Procurement,
  asset: { readonly new_asset_id: string } | { readonly link_asset_id: string },
): DomainResult<ProcurementReceipt> {
  const leader = requireLeader(actor, "receive procurement");
  if (!leader.ok) return leader;
  if (procurement.status === "received" && procurement.asset_id !== null) {
    return ok({ procurement, asset_id: procurement.asset_id, asset_created: false });
  }
  if (procurement.status !== "ordered") {
    return transitionRejected(`A ${procurement.status} procurement cannot be received.`);
  }
  const created = "new_asset_id" in asset;
  const asset_id = created ? asset.new_asset_id : asset.link_asset_id;
  if (asset_id.trim().length === 0) {
    return validationFailed("Receiving procurement needs an asset to create or link.");
  }
  return ok({ procurement: { ...procurement, status: "received", asset_id }, asset_id, asset_created: created });
}
