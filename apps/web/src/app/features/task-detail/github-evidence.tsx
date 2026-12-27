import type { EvidenceSourceState } from "@dotteam/shared/contracts/github-evidence";
import type { TaskEvidenceProvenance } from "@dotteam/shared/contracts/tasks";
import {
  Ban,
  CircleAlert,
  CircleCheck,
  CircleMinus,
  CircleQuestionMark,
  CircleX,
  Clock,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  History,
  SkipForward,
  TimerOff,
  type LucideIcon,
} from "lucide-react";
import { personName } from "@/components/execution/logic/task-labels";
import { Badge } from "@/components/ui/badge";
import { githubRepositoryUrl } from "../../../lib/integrations/github-url";
import { formatWibInstant } from "../../lib/format";
import { ACCEPTED_EVIDENCE_LABEL, CANDIDATE_EVIDENCE_LABEL, githubSourceName } from "./task-detail-model";

// GitHub evidence on UI-06 (`ui.task-github-evidence`, TASK-129, `B05-L2-04`,
// DEC-022, DEC-027): state badge, repository, source actor, WIB time and
// whether a person accepted it. Every state is text plus an outline icon; the
// icon's color only repeats the text. A passed check is still a candidate.

interface StateView {
  label: string;
  icon: LucideIcon;
  /** Icon color. */
  tone: string;
}

const NEUTRAL = "text-text-muted";

const STATE_VIEWS: Readonly<Record<EvidenceSourceState, StateView>> = {
  open: { label: "Open", icon: GitPullRequest, tone: NEUTRAL },
  closed: { label: "Closed", icon: GitPullRequestClosed, tone: NEUTRAL },
  merged: { label: "Merged", icon: GitMerge, tone: NEUTRAL },
  passed: { label: "Passed", icon: CircleCheck, tone: "text-success-text" },
  failed: { label: "Failed", icon: CircleX, tone: "text-danger-text" },
  pending: { label: "Pending", icon: Clock, tone: NEUTRAL },
  cancelled: { label: "Cancelled", icon: Ban, tone: NEUTRAL },
  skipped: { label: "Skipped", icon: SkipForward, tone: NEUTRAL },
  neutral: { label: "Neutral", icon: CircleMinus, tone: NEUTRAL },
  timed_out: { label: "Timed out", icon: TimerOff, tone: "text-danger-text" },
  action_required: { label: "Action required", icon: CircleAlert, tone: "text-warning-text" },
  stale: { label: "Stale", icon: History, tone: NEUTRAL },
};

/** The words and icon of a state; a state this version does not know shows its stored name. */
function stateView(state: string): StateView {
  return Object.hasOwn(STATE_VIEWS, state)
    ? STATE_VIEWS[state as EvidenceSourceState]
    : { label: state, icon: CircleQuestionMark, tone: NEUTRAL };
}

export function GithubStateBadge({ state }: { state: string }) {
  const { label, icon: Icon, tone } = stateView(state);
  return (
    <Badge variant="outline" data-github-state={state} className="max-w-full shrink">
      <Icon aria-hidden="true" className={tone} />
      <span className="truncate">{label}</span>
    </Badge>
  );
}

/** The evidence name, linked only when its address passes the repository allowlist again here. */
export function GithubEvidenceLink({
  provenance,
  name,
  className,
}: {
  provenance: TaskEvidenceProvenance;
  name: string;
  className: string;
}) {
  const url = githubRepositoryUrl(provenance.url, provenance.repoFullName);
  return url === null ? (
    <span className="font-medium text-foreground [overflow-wrap:anywhere]">{name}</span>
  ) : (
    <a href={url} target="_blank" rel="noopener noreferrer" className={className}>
      {name}
    </a>
  );
}

/** State, source and acceptance of one GitHub evidence row. */
export function GithubEvidenceSource({
  provenance,
  withdrawn,
}: {
  provenance: TaskEvidenceProvenance;
  /** Withdrawn evidence is neither a candidate nor accepted any more. */
  withdrawn: boolean;
}) {
  const { accepted } = provenance;
  return (
    <>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-0.5 text-text-secondary">
        <GithubStateBadge state={provenance.sourceState} />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {githubSourceName(provenance)} · <span data-github-repo="">{provenance.repoFullName}</span>
        </span>
      </span>
      <span className="text-xs text-text-secondary [overflow-wrap:anywhere]">
        By <span data-github-actor="">{provenance.sourceActor}</span> on GitHub ·{" "}
        <time dateTime={provenance.sourceUpdatedAt} className="whitespace-nowrap">{formatWibInstant(provenance.sourceUpdatedAt)}</time>
      </span>
      {withdrawn ? null : (
        <span data-evidence-acceptance={accepted === null ? "candidate" : "accepted"} className="text-xs text-text-secondary">
          <span className="font-medium text-foreground">
            {accepted === null ? CANDIDATE_EVIDENCE_LABEL : ACCEPTED_EVIDENCE_LABEL}
          </span>
          {accepted === null ? null : (
            <>
              {" "}
              · {personName(accepted.by.name)} · <time dateTime={accepted.at} className="whitespace-nowrap">{formatWibInstant(accepted.at)}</time>
            </>
          )}
        </span>
      )}
    </>
  );
}
