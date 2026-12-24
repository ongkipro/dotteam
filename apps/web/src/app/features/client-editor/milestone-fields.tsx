import { CLIENT_MILESTONE_TITLE_MAX_LENGTH, type ClientJourneyDraft } from "@dotteam/shared/contracts/client-journey";
import { DataState } from "@/components/data-state/data-state";
import { milestoneStatusLabel } from "@/components/coordination/logic/milestone";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useProjectMilestones } from "../../api/milestones";
import { formatCalendarDate } from "../../lib/format";
import { FieldError } from "../project-timeline/timeline-dialog";
import { EditorField, EditorSection } from "./editor-field";

type DraftMilestone = ClientJourneyDraft["milestones"][number];

/**
 * Milestones of the current baseline with a client-facing title each. Hiding
 * one never changes the published progress (`B04-L2-03`), and the section says
 * so. Rows of milestones that left the plan stay until they are removed.
 */
export function MilestoneFields({
  projectId,
  idPrefix,
  rows,
  onChange,
  errors,
  disabled,
}: {
  projectId: string;
  idPrefix: string;
  rows: readonly DraftMilestone[];
  onChange: (rows: DraftMilestone[]) => void;
  errors: Readonly<Record<string, string>>;
  disabled: boolean;
}) {
  const plan = useProjectMilestones(projectId);
  const planned = plan.data?.milestones.filter((milestone) => milestone.status !== "excluded") ?? [];
  const left = plan.data === undefined ? [] : rows.filter((row) => !planned.some((milestone) => milestone.id === row.milestoneId));

  function change(milestoneId: string, patch: Partial<DraftMilestone>) {
    const current = rows.find((row) => row.milestoneId === milestoneId);
    onChange(
      current === undefined
        ? [...rows, { milestoneId, publicTitle: "", visible: false, ...patch }]
        : rows.map((row) => (row === current ? { ...row, ...patch } : row)),
    );
  }

  return (
    <EditorSection
      id={`${idPrefix}-milestones`}
      title="Milestones"
      description="Choose which milestones clients see and what they are called. Published progress always covers every agreed milestone, including hidden ones."
    >
      {plan.isPending ? (
        <DataState state="loading" label="Loading milestones…" rows={2} className="py-0 [&_[data-slot=skeleton]]:animate-none" />
      ) : plan.data === undefined ? (
        <DataState
          state="error"
          title="The milestones could not be loaded."
          onRetry={() => void plan.refetch()}
          retrying={plan.isFetching}
          className="py-0"
        />
      ) : planned.length === 0 ? (
        <p className="text-sm text-text-secondary">This project has no agreed milestones yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {planned.map((milestone) => {
            const row = rows.find((candidate) => candidate.milestoneId === milestone.id);
            const visible = row?.visible ?? false;
            const id = `${idPrefix}-milestone-${milestone.id}`;
            return (
              <li key={milestone.id} data-editor-milestone={milestone.id} className="flex min-w-0 flex-col gap-3 py-3 first:pt-0 last:pb-0">
                <div className="flex min-h-11 items-center gap-3 md:min-h-8">
                  <Checkbox
                    id={`${id}-visible`}
                    checked={visible}
                    disabled={disabled}
                    onCheckedChange={(checked) => change(milestone.id, { visible: checked === true })}
                  />
                  <Label htmlFor={`${id}-visible`} className="flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center gap-0.5 md:min-h-8">
                    <span className="break-words [overflow-wrap:anywhere]">Show {milestone.name}</span>
                    <span className="font-normal text-text-secondary">
                      {milestoneStatusLabel(milestone.status)} · target {formatCalendarDate(milestone.targetDate)}
                    </span>
                  </Label>
                </div>
                {visible ? (
                  <EditorField
                    id={`${id}-title`}
                    label={`Client-facing title for ${milestone.name}`}
                    value={row?.publicTitle ?? ""}
                    maxLength={CLIENT_MILESTONE_TITLE_MAX_LENGTH}
                    disabled={disabled}
                    error={errors[`milestones.${milestone.id}.publicTitle`]}
                    onChange={(publicTitle) => change(milestone.id, { publicTitle })}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {left.length > 0 ? (
        <div className="flex flex-col items-start gap-2 text-sm">
          <p className="text-text-secondary">
            {left.length === 1 ? "1 milestone in this draft is" : `${left.length} milestones in this draft are`} no longer in the plan and
            will not be published.
          </p>
          <Button
            type="button"
            variant="outline"
            className="h-11 md:h-9"
            disabled={disabled}
            onClick={() => onChange(rows.filter((row) => !left.includes(row)))}
          >
            Remove from draft
          </Button>
        </div>
      ) : null}
      <FieldError id={`${idPrefix}-milestones-error`} message={errors.milestones} />
    </EditorSection>
  );
}
