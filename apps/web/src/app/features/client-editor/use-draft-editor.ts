import { CLIENT_JOURNEY_REJECTION_REASONS, type ClientJourneyResponse } from "@dotteam/shared/contracts/client-journey";
import { useState } from "react";
import { ApiError } from "../../api/client";
import { useClientJourney, useSaveClientDraft } from "../../api/client-publications";
import {
  afterSave,
  draftOfForm,
  editorStateOf,
  fieldProblems,
  followSavedDraft,
  hasUnsavedChanges,
  isBehind,
  mergeLatestDraft,
  type DraftOverlap,
  type EditorForm,
  type FieldProblems,
} from "./editor-form";
import { IntentKeys, isVersionConflict, refusalMessage } from "./publication-rules";

// Draft editing state of the `UI-10` publication editor (`ui.client-editor`,
// TASK-103): what is typed against the saved draft it started from, saving at
// `expectedVersion`, and recovery from a `409` without losing typed text
// (`B04-L2-02`).

export type Journey = ClientJourneyResponse["journey"];

export type SaveOutcome = "saved" | "refused" | "conflict" | "failed";

export function useDraftEditor(projectId: string, journey: Journey) {
  const saved = { draft: journey.draft, version: journey.draftVersion };
  const [state, setState] = useState(() => editorStateOf(saved));
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<FieldProblems | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [overlaps, setOverlaps] = useState<DraftOverlap[] | null>(null);
  const [loadingLatest, setLoadingLatest] = useState(false);
  const [keys] = useState(() => new IntentKeys());
  const { refetch } = useClientJourney(projectId);
  const save = useSaveClientDraft();

  // While a save runs, its own answer moves the version (`afterSave`).
  const followed = saving || conflict ? state : followSavedDraft(state, saved);
  if (followed !== state) setState(followed);

  async function submit(): Promise<SaveOutcome> {
    if (saving) return "failed";
    const draft = draftOfForm(state.form);
    const rowKeys = state.form.deliverables.map((row) => row.key);
    const input = { draft, expectedVersion: state.base.version };
    setSaving(true);
    setSaveError(null);
    setRefused(null);
    try {
      const response = await save.mutateAsync({ projectId, input, idempotencyKey: keys.keyFor("save", input) });
      keys.settled("save");
      setState((current) => afterSave(current, { draft: response.draft, version: response.version }, rowKeys));
      setOverlaps(null);
      return "saved";
    } catch (error) {
      if (error instanceof ApiError && isVersionConflict(error)) {
        keys.settled("save");
        setConflict(true);
        return "conflict";
      }
      if (error instanceof ApiError && Object.keys(error.fieldErrors).length > 0) {
        setRefused(fieldProblems(error.fieldErrors, { draft, rowKeys }));
        return "refused";
      }
      setSaveError(refusalMessage(error));
      if (error instanceof ApiError && error.reason === CLIENT_JOURNEY_REJECTION_REASONS.projectArchived) void refetch();
      return "failed";
    } finally {
      setSaving(false);
    }
  }

  /** Loads the latest saved draft under the typed text and names what changed on both sides. */
  async function loadLatest(): Promise<void> {
    setLoadingLatest(true);
    setSaveError(null);
    const { data, isError } = await refetch();
    setLoadingLatest(false);
    if (data === undefined || isError) {
      setSaveError("The latest draft could not be loaded. Your text is still here. Check your connection, then try again.");
      return;
    }
    const merged = mergeLatestDraft(state, { draft: data.draft, version: data.draftVersion });
    setState(merged.state);
    setOverlaps(merged.overlaps);
    setRefused(null);
    setConflict(false);
  }

  return {
    base: state.base,
    form: state.form,
    setForm: (update: (form: EditorForm) => EditorForm) =>
      setState((current) => ({ ...current, form: update(current.form) })),
    unsavedChanges: hasUnsavedChanges(state),
    saving,
    submit,
    refused,
    saveError,
    changedElsewhere: conflict || isBehind(state, saved),
    loadLatest,
    loadingLatest,
    /** After `loadLatest`: what was changed on both sides (`null` until then and after a save). */
    overlaps,
  };
}
export type DraftEditor = ReturnType<typeof useDraftEditor>;
