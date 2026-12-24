import {
  EXTERNAL_APPROVAL_LABEL,
  type ClientExternalApproval,
  type ClientPublicationStatus,
  type ClientPublicationSummary,
} from "@dotteam/shared/contracts/client-journey";
import { useRef, useState } from "react";
import { DataState } from "@/components/data-state/data-state";
import { StatusDot, type StatusDotTone } from "@/components/coordination/status-dot";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";
import { DIALOG_BUTTON, focusTriggerOr } from "../project-timeline/timeline-dialog";
import { ApprovalDialog, WithdrawDialog, type WithdrawTarget } from "./publication-dialogs";
import { APPROVAL_CHANNEL_LABELS, DELIVERABLE_KIND_LABELS, PUBLICATION_STATUS_LABELS } from "./publication-rules";

const STATUS_TONES: Readonly<Record<ClientPublicationStatus, StatusDotTone>> = {
  current: "success",
  superseded: "neutral",
  withdrawn: "danger",
};

const WRAP = "min-w-0 break-words [overflow-wrap:anywhere]";

/** Immutable publications, newest first, with their withdrawals and recorded approvals. */
export function PublicationHistory({
  projectId,
  journeyVersion,
  history,
  reloadVersion,
}: {
  projectId: string;
  journeyVersion: number | null;
  history: readonly ClientPublicationSummary[];
  reloadVersion: () => Promise<number | null>;
}) {
  const [withdrawing, setWithdrawing] = useState<WithdrawTarget | null>(null);
  const [approving, setApproving] = useState<ClientPublicationSummary | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const dialog = {
    projectId,
    journeyVersion: journeyVersion ?? 1,
    reloadVersion,
    returnFocus: () => focusTriggerOr(triggerRef.current, headingRef.current),
  };

  return (
    <section aria-labelledby="client-history" className="flex min-w-0 flex-col gap-4 border-t border-border pt-6">
      <h2 id="client-history" ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-foreground outline-none">
        History
      </h2>
      {history.length === 0 ? (
        <DataState state="empty" title="Nothing published yet" description="Each published version is listed here." className="py-0" />
      ) : (
        <ol className="flex flex-col divide-y divide-border">
          {history.map((publication) => (
            <HistoryItem
              key={publication.id}
              publication={publication}
              onWithdraw={(trigger, deliverable) => {
                triggerRef.current = trigger;
                setWithdrawing({ publication, deliverable });
              }}
              onApprove={(trigger) => {
                triggerRef.current = trigger;
                setApproving(publication);
              }}
            />
          ))}
        </ol>
      )}
      <WithdrawDialog {...dialog} target={withdrawing} onOpenChange={(open) => (open ? undefined : setWithdrawing(null))} />
      <ApprovalDialog {...dialog} publication={approving} onOpenChange={(open) => (open ? undefined : setApproving(null))} />
    </section>
  );
}

function HistoryItem({
  publication,
  onWithdraw,
  onApprove,
}: {
  publication: ClientPublicationSummary;
  onWithdraw: (trigger: HTMLElement, deliverable: WithdrawTarget["deliverable"]) => void;
  onApprove: (trigger: HTMLElement) => void;
}) {
  const version = `version ${publication.pubVersion}`;
  const live = publication.status !== "withdrawn";
  return (
    <li
      data-publication-version={publication.pubVersion}
      data-publication-status={publication.status}
      className="flex min-w-0 flex-col gap-3 py-4 text-sm first:pt-0"
    >
      <div className="flex min-w-0 flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-semibold text-foreground tabular-nums">v{publication.pubVersion}</span>
            <span data-slot="publication-status" className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <StatusDot tone={STATUS_TONES[publication.status]} />
              {PUBLICATION_STATUS_LABELS[publication.status]}
            </span>
          </p>
          <p className={`${WRAP} text-text-secondary`}>
            <time dateTime={publication.publishedAt} className="tabular-nums">
              {formatWibInstant(publication.publishedAt)}
            </time>{" "}
            by {personName(publication.publishedBy.name)}
          </p>
          <p className={`${WRAP} text-text-secondary`}>
            {publication.changeNote === null ? "No change note" : `Change note: ${publication.changeNote}`}
          </p>
          {publication.withdrawal === null ? null : <WithdrawalLine withdrawal={publication.withdrawal} />}
        </div>
        {live ? (
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              className={DIALOG_BUTTON}
              aria-label={`Record external approval for ${version}`}
              onClick={(event) => onApprove(event.currentTarget)}
            >
              Record external approval
            </Button>
            <Button
              type="button"
              variant="outline"
              className={DIALOG_BUTTON}
              aria-label={`Withdraw ${version}`}
              onClick={(event) => onWithdraw(event.currentTarget, null)}
            >
              Withdraw
            </Button>
          </div>
        ) : null}
      </div>
      {publication.deliverables.length === 0 ? null : (
        <ul aria-label={`Deliverables of ${version}`} className="flex min-w-0 flex-col gap-1">
          {publication.deliverables.map((deliverable) => (
            <li
              key={deliverable.assetId}
              data-publication-deliverable={deliverable.withdrawal === null ? "available" : "withdrawn"}
              className="flex min-w-0 items-center justify-between gap-3"
            >
              <div className={WRAP}>
                <span className="text-foreground">{deliverable.title}</span>{" "}
                <span className="text-text-secondary">· {DELIVERABLE_KIND_LABELS[deliverable.kind]}</span>
                {deliverable.withdrawal === null ? null : <WithdrawalLine withdrawal={deliverable.withdrawal} />}
              </div>
              {live && deliverable.withdrawal === null ? (
                <Button
                  type="button"
                  variant="ghost"
                  className={DIALOG_BUTTON}
                  aria-label={`Withdraw ${deliverable.title} from ${version}`}
                  onClick={(event) => onWithdraw(event.currentTarget, deliverable)}
                >
                  Withdraw
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {publication.approvals.length === 0 ? null : (
        <ul aria-label={`Approvals of ${version}`} className="flex min-w-0 flex-col gap-3">
          {publication.approvals.map((approval) => (
            <ApprovalItem
              key={approval.id}
              approval={approval}
              deliverable={publication.deliverables.find((entry) => entry.assetId === approval.assetId)?.title ?? null}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function WithdrawalLine({ withdrawal }: { withdrawal: NonNullable<ClientPublicationSummary["withdrawal"]> }) {
  return (
    <p data-slot="withdrawal" className={`${WRAP} text-text-secondary`}>
      Withdrawn{" "}
      <time dateTime={withdrawal.withdrawnAt} className="tabular-nums">
        {formatWibInstant(withdrawal.withdrawnAt)}
      </time>{" "}
      by {personName(withdrawal.withdrawnBy.name)}: {withdrawal.reason}
    </p>
  );
}

/** The typed approver and the member who recorded it are separate lines (`B04-L2-10`). */
function ApprovalItem({ approval, deliverable }: { approval: ClientExternalApproval; deliverable: string | null }) {
  return (
    <li data-publication-approval={approval.id} className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border p-3">
      <p className="font-medium text-foreground">{EXTERNAL_APPROVAL_LABEL}</p>
      <p className={`${WRAP} text-foreground`}>
        Approved by {approval.approverName} via {APPROVAL_CHANNEL_LABELS[approval.channel]} on{" "}
        <time dateTime={approval.approvedOn} className="tabular-nums">
          {formatCalendarDate(approval.approvedOn)}
        </time>{" "}
        · {deliverable ?? "whole version"}
      </p>
      <p className={`${WRAP} text-text-secondary`}>Evidence: {approval.evidenceReference}</p>
      {approval.note === null ? null : <p className={`${WRAP} text-text-secondary`}>Note: {approval.note}</p>}
      <p data-slot="approval-recorder" className={`${WRAP} text-text-secondary`}>
        Recorded by {personName(approval.recordedBy.name)},{" "}
        <time dateTime={approval.recordedAt} className="tabular-nums">
          {formatWibInstant(approval.recordedAt)}
        </time>
      </p>
    </li>
  );
}
