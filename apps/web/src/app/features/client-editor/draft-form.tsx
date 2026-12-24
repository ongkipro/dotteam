import {
  CLIENT_CONTACT_CHANNEL_MAX_LENGTH,
  CLIENT_CONTACT_NAME_MAX_LENGTH,
  CLIENT_HEADLINE_MAX_LENGTH,
  CLIENT_NEXT_ACTION_MAX_LENGTH,
  CLIENT_NEXT_ACTION_OWNERS,
  CLIENT_OBJECTIVE_MAX_LENGTH,
  CLIENT_RISK_NOTE_MAX_LENGTH,
  CLIENT_UPDATE_DETAILS_MAX_LENGTH,
  CLIENT_UPDATE_SUMMARY_MAX_LENGTH,
  type ClientNextActionOwner,
} from "@dotteam/shared/contracts/client-journey";
import { useId, type FormEvent, type RefObject } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DIALOG_BUTTON, DIALOG_FIELD, FieldError } from "../project-timeline/timeline-dialog";
import { DeliverableFields } from "./deliverable-fields";
import { EditorField, EditorSection } from "./editor-field";
import { FORM_ERROR_KEY, TEXT_FIELD_LABELS, textFieldValue, withTextField, type TextFieldPath } from "./editor-form";
import { MilestoneFields } from "./milestone-fields";
import { DRAFT_CHANGED_DETAIL, DRAFT_CHANGED_TITLE } from "./publication-rules";
import type { DraftEditor } from "./use-draft-editor";

const NEXT_ACTION_OWNER_LABELS: Readonly<Record<ClientNextActionOwner, string>> = {
  none: "No action needed",
  client: "Client",
  agency: "Agency",
};

/** The seven sections of the client draft (`B04-L2-12`) with one Save bar that stays in view. */
export function DraftForm({
  projectId,
  editor,
  errors,
  readOnly,
  onSave,
  formRef,
}: {
  projectId: string;
  editor: DraftEditor;
  errors: Readonly<Record<string, string>>;
  readOnly: boolean;
  onSave: () => void;
  formRef: RefObject<HTMLFormElement | null>;
}) {
  const ids = useId();
  const { form, setForm } = editor;

  const field = (
    path: TextFieldPath,
    props: { multiline?: boolean; type?: "date"; maxLength?: number; hint?: string } = {},
  ) => (
    <EditorField
      id={`${ids}-${path}`}
      label={TEXT_FIELD_LABELS[path]}
      value={textFieldValue(form, path)}
      onChange={(value) => setForm((current) => withTextField(current, path, value))}
      error={errors[path]}
      disabled={readOnly}
      {...props}
    />
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSave();
  }

  let saveState = editor.base.version === null ? "Not saved yet" : "All changes saved";
  if (editor.unsavedChanges) saveState = "Unsaved changes";
  if (editor.saving) saveState = "Saving…";

  return (
    <form ref={formRef} noValidate onSubmit={submit} aria-label="Client draft" className="flex min-w-0 flex-col gap-6">
      {readOnly ? null : (
        <div className="sticky top-16 z-[5] -mx-1 flex items-center justify-between gap-3 border-b border-border bg-background px-1 py-2">
          <p role="status" data-slot="draft-save-state" className="text-sm text-text-secondary">
            {saveState}
          </p>
          <Button
            type="submit"
            className={DIALOG_BUTTON}
            disabled={editor.saving || editor.changedElsewhere || !editor.unsavedChanges}
          >
            {editor.saving ? "Saving…" : "Save draft"}
          </Button>
        </div>
      )}
      <EditorAlerts editor={editor} readOnly={readOnly} formError={errors[FORM_ERROR_KEY]} />

      <div className="flex min-w-0 flex-col gap-6">
        <EditorSection id={`${ids}-summary`} title="Summary">
          {field("headline", { maxLength: CLIENT_HEADLINE_MAX_LENGTH })}
          {field("objective", { multiline: true, maxLength: CLIENT_OBJECTIVE_MAX_LENGTH })}
          <div className="grid gap-4 sm:grid-cols-2">
            {field("reportingPeriod.start", { type: "date" })}
            {field("reportingPeriod.end", { type: "date" })}
          </div>
        </EditorSection>

        <EditorSection id={`${ids}-update`} title="Latest update">
          {field("latestUpdate.summary", { multiline: true, maxLength: CLIENT_UPDATE_SUMMARY_MAX_LENGTH })}
          {field("latestUpdate.details", { multiline: true, maxLength: CLIENT_UPDATE_DETAILS_MAX_LENGTH })}
        </EditorSection>

        <EditorSection id={`${ids}-next`} title="Next action">
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={`${ids}-next-owner`}>{TEXT_FIELD_LABELS["nextAction.owner"]}</Label>
            <Select
              value={form.nextAction.owner}
              disabled={readOnly}
              onValueChange={(owner) => setForm((current) => withTextField(current, "nextAction.owner", owner))}
            >
              <SelectTrigger
                id={`${ids}-next-owner`}
                aria-invalid={errors["nextAction.owner"] === undefined ? undefined : true}
                aria-describedby={errors["nextAction.owner"] === undefined ? undefined : `${ids}-next-owner-error`}
                className={`${DIALOG_FIELD} w-full data-[size=default]:h-11 md:data-[size=default]:h-9`}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CLIENT_NEXT_ACTION_OWNERS.map((owner) => (
                  <SelectItem key={owner} value={owner} className="min-h-11 md:min-h-8">
                    {NEXT_ACTION_OWNER_LABELS[owner]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError id={`${ids}-next-owner-error`} message={errors["nextAction.owner"]} />
          </div>
          {form.nextAction.owner === "none" ? null : (
            <>
              {field("nextAction.text", { multiline: true, maxLength: CLIENT_NEXT_ACTION_MAX_LENGTH })}
              {field("nextAction.dueDate", { type: "date" })}
            </>
          )}
        </EditorSection>

        <MilestoneFields
          projectId={projectId}
          idPrefix={ids}
          rows={form.milestones}
          errors={errors}
          disabled={readOnly}
          onChange={(milestones) => setForm((current) => ({ ...current, milestones }))}
        />
        <DeliverableFields
          projectId={projectId}
          idPrefix={ids}
          rows={form.deliverables}
          errors={errors}
          disabled={readOnly}
          onChange={(deliverables) => setForm((current) => ({ ...current, deliverables }))}
        />

        <EditorSection id={`${ids}-contact`} title="Contact">
          {field("contact.name", { maxLength: CLIENT_CONTACT_NAME_MAX_LENGTH })}
          {field("contact.channel", { maxLength: CLIENT_CONTACT_CHANNEL_MAX_LENGTH, hint: "Shown as plain text, for example a phone number." })}
        </EditorSection>

        <EditorSection id={`${ids}-risk`} title="Risk note">
          {field("riskNote", {
            multiline: true,
            maxLength: CLIENT_RISK_NOTE_MAX_LENGTH,
            hint: "Required when the project is at risk or off track, and published only then.",
          })}
        </EditorSection>
      </div>
    </form>
  );
}

function EditorAlerts({
  editor,
  readOnly,
  formError,
}: {
  editor: DraftEditor;
  readOnly: boolean;
  formError: string | undefined;
}) {
  const message = editor.saveError ?? formError;
  return (
    <>
      {editor.changedElsewhere && !readOnly ? (
        <Alert data-editor-alert="draft-changed">
          <AlertTitle>{DRAFT_CHANGED_TITLE}</AlertTitle>
          <AlertDescription>
            <p>{DRAFT_CHANGED_DETAIL}</p>
            <Button
              type="button"
              variant="outline"
              className={`${DIALOG_BUTTON} mt-1 text-foreground`}
              disabled={editor.loadingLatest}
              onClick={() => void editor.loadLatest()}
            >
              {editor.loadingLatest ? "Loading…" : "Load latest draft"}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {editor.overlaps === null ? null : (
        <Alert data-editor-alert="draft-merged">
          <AlertTitle>Latest draft loaded</AlertTitle>
          <AlertDescription>
            {editor.overlaps.length === 0 ? (
              <p>Your unsaved text is kept. Check the draft, then save.</p>
            ) : (
              <>
                <p>These were also changed elsewhere. Your version is kept; saving replaces the other one:</p>
                <ul className="flex min-w-0 list-disc flex-col gap-1 ps-4">
                  {editor.overlaps.map((overlap) => (
                    <li key={overlap.label} className="break-words whitespace-pre-line [overflow-wrap:anywhere]">
                      <span className="font-medium text-foreground">{overlap.label}</span>
                      {overlap.latest === null ? null : `: ${overlap.latest.trim() === "" ? "(emptied)" : overlap.latest}`}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </AlertDescription>
        </Alert>
      )}
      {message === undefined ? null : (
        <Alert variant="destructive" data-editor-alert="save-failed">
          <AlertTitle>{editor.saveError === null ? "Check the draft" : "Not saved"}</AlertTitle>
          <AlertDescription>
            <p>{message}</p>
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}
