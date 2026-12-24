import type { FieldErrors } from "@dotteam/shared/contracts/common";
import type { ClientDraftDeliverable, ClientJourneyDraft } from "@dotteam/shared/contracts/client-journey";

// Pure form state of the `UI-10` publication editor (`ui.client-editor`,
// TASK-103, `B04-L2-02`). The editor keeps the saved draft it started from
// (`base`) beside what is typed (`form`), so it can tell unsaved text apart,
// take over a newer saved draft without losing any of it, and put each server
// field error (`draft.deliverables.0.altText`) at the row it was about even
// after rows were removed. No React and no rules of its own: completeness, limits and
// health are the API's answers.

/** A deliverable with a key that survives editing, saving and removing others. */
export interface DeliverableRow {
  key: string;
  item: ClientDraftDeliverable;
}

/** What is typed. Dates are input values: `""` is none. */
export interface EditorForm {
  headline: string;
  objective: string;
  latestUpdate: ClientJourneyDraft["latestUpdate"];
  nextAction: { owner: ClientJourneyDraft["nextAction"]["owner"]; text: string; dueDate: string };
  contact: ClientJourneyDraft["contact"];
  riskNote: string;
  reportingPeriod: { start: string; end: string };
  milestones: ClientJourneyDraft["milestones"];
  deliverables: DeliverableRow[];
}

/** The saved draft the form started from. */
export interface EditorBase {
  draft: ClientJourneyDraft;
  /** `null` before the first save. */
  version: number | null;
  /** Row key of each `draft.deliverables` entry, in order. */
  rowKeys: readonly string[];
}

export interface EditorState {
  base: EditorBase;
  form: EditorForm;
}

export interface SavedDraft {
  draft: ClientJourneyDraft;
  version: number | null;
}

/** Text fields by draft path, with the label the editor shows. */
export const TEXT_FIELD_LABELS = {
  headline: "Headline",
  objective: "Objective",
  "latestUpdate.summary": "Update summary",
  "latestUpdate.details": "Update details",
  "reportingPeriod.start": "Reporting period start",
  "reportingPeriod.end": "Reporting period end",
  "nextAction.owner": "Who acts next",
  "nextAction.text": "Next action",
  "nextAction.dueDate": "Due date",
  "contact.name": "Contact name",
  "contact.channel": "Contact channel",
  riskNote: "Risk note",
} as const;
export type TextFieldPath = keyof typeof TEXT_FIELD_LABELS;
export const TEXT_FIELD_PATHS = Object.keys(TEXT_FIELD_LABELS) as TextFieldPath[];

export function textFieldValue(form: EditorForm, path: TextFieldPath): string {
  const [group, field] = path.split(".") as [keyof EditorForm, string | undefined];
  const value = form[group];
  return field === undefined ? (value as string) : (value as unknown as Record<string, string>)[field] ?? "";
}

export function withTextField(form: EditorForm, path: TextFieldPath, value: string): EditorForm {
  const [group, field] = path.split(".") as [keyof EditorForm, string | undefined];
  return field === undefined
    ? { ...form, [group]: value }
    : { ...form, [group]: { ...(form[group] as object), [field]: value } };
}

export function newRowKey(): string {
  return crypto.randomUUID();
}

export function formOfDraft(draft: ClientJourneyDraft, rowKeys: readonly string[]): EditorForm {
  return {
    headline: draft.headline,
    objective: draft.objective,
    latestUpdate: { ...draft.latestUpdate },
    nextAction: { ...draft.nextAction, dueDate: draft.nextAction.dueDate ?? "" },
    contact: { ...draft.contact },
    riskNote: draft.riskNote,
    reportingPeriod: { start: draft.reportingPeriod?.start ?? "", end: draft.reportingPeriod?.end ?? "" },
    milestones: draft.milestones.map((row) => ({ ...row })),
    deliverables: draft.deliverables.map((item, index) => ({ key: rowKeys[index] ?? newRowKey(), item: { ...item } })),
  };
}

export function editorStateOf(saved: SavedDraft): EditorState {
  const rowKeys = saved.draft.deliverables.map(newRowKey);
  return { base: { ...saved, rowKeys }, form: formOfDraft(saved.draft, rowKeys) };
}

function trimmedItem(item: ClientDraftDeliverable): ClientDraftDeliverable {
  return item.kind === "file"
    ? { ...item, title: item.title.trim(), altText: item.altText.trim() }
    : { ...item, title: item.title.trim(), url: item.url.trim() };
}

/** The milestone rows worth sending: a hidden row without a title says the same as no row. */
function meaningfulMilestones(rows: ClientJourneyDraft["milestones"]): ClientJourneyDraft["milestones"] {
  return rows
    .map((row) => ({ ...row, publicTitle: row.publicTitle.trim() }))
    .filter((row) => row.visible || row.publicTitle !== "");
}

/** The whole draft a save sends, trimmed like the API trims it. */
export function draftOfForm(form: EditorForm): ClientJourneyDraft {
  const { start, end } = form.reportingPeriod;
  return {
    headline: form.headline.trim(),
    objective: form.objective.trim(),
    latestUpdate: { summary: form.latestUpdate.summary.trim(), details: form.latestUpdate.details.trim() },
    nextAction: {
      owner: form.nextAction.owner,
      text: form.nextAction.text.trim(),
      dueDate: form.nextAction.dueDate === "" ? null : form.nextAction.dueDate,
    },
    contact: { name: form.contact.name.trim(), channel: form.contact.channel.trim() },
    riskNote: form.riskNote.trim(),
    milestones: meaningfulMilestones(form.milestones),
    deliverables: form.deliverables.map((row) => trimmedItem(row.item)),
    reportingPeriod: start === "" && end === "" ? null : { start, end },
  };
}

function sameContent(a: EditorForm, b: EditorForm): boolean {
  const comparable = (form: EditorForm) => {
    const draft = draftOfForm(form);
    // Row order carries no meaning for milestones: the page follows the plan.
    return JSON.stringify({
      ...draft,
      milestones: [...draft.milestones].sort((x, y) => x.milestoneId.localeCompare(y.milestoneId)),
    });
  };
  return comparable(a) === comparable(b);
}

function baseForm(base: EditorBase): EditorForm {
  return formOfDraft(base.draft, base.rowKeys);
}

/** True while the form holds anything the saved draft does not. */
export function hasUnsavedChanges(state: EditorState): boolean {
  return !sameContent(state.form, baseForm(state.base));
}

function isNewer(saved: SavedDraft, base: EditorBase): boolean {
  return (saved.version ?? 0) > (base.version ?? 0);
}

/**
 * Follows the draft the server reports. A version that moved without a draft
 * change (a publish, withdrawal or approval) only moves the version; a newer
 * draft is taken over when nothing unsaved is typed. Otherwise the state is
 * returned unchanged: the editor shows the conflict and keeps the text.
 */
export function followSavedDraft(state: EditorState, saved: SavedDraft): EditorState {
  if (!isNewer(saved, state.base)) return state;
  const savedForm = formOfDraft(saved.draft, state.base.rowKeys);
  if (sameContent(savedForm, baseForm(state.base))) {
    return { ...state, base: { ...state.base, draft: saved.draft, version: saved.version } };
  }
  return hasUnsavedChanges(state) && !sameContent(savedForm, state.form) ? state : editorStateOf(saved);
}

/** The draft changed elsewhere and the form holds text that is not in it. */
export function isBehind(state: EditorState, saved: SavedDraft): boolean {
  return isNewer(saved, state.base);
}

/** After a save: the sent rows keep their keys, and text typed while it ran stays unsaved. */
export function afterSave(state: EditorState, saved: SavedDraft, sentRowKeys: readonly string[]): EditorState {
  return { ...state, base: { ...saved, rowKeys: sentRowKeys } };
}

/** One part both sides changed; `latest` is the text saved elsewhere, when it is one text. */
export interface DraftOverlap {
  label: string;
  latest: string | null;
}

/**
 * Loads the latest saved draft under the typed text: every field, milestone
 * row or deliverable list the reader changed keeps their version, everything
 * else takes the saved one. `overlaps` names what changed on both sides.
 */
export function mergeLatestDraft(state: EditorState, latest: SavedDraft): { state: EditorState; overlaps: DraftOverlap[] } {
  const before = baseForm(state.base);
  const mine = state.form;
  const next = editorStateOf(latest);
  const overlaps: DraftOverlap[] = [];
  let form = next.form;

  for (const path of TEXT_FIELD_PATHS) {
    const typed = textFieldValue(mine, path);
    const saved = textFieldValue(next.form, path);
    const start = textFieldValue(before, path).trim();
    if (typed.trim() === start) continue;
    form = withTextField(form, path, typed);
    if (saved.trim() !== start && saved.trim() !== typed.trim()) {
      overlaps.push({ label: TEXT_FIELD_LABELS[path], latest: saved });
    }
  }

  const rowOf = (rows: ClientJourneyDraft["milestones"], id: string) =>
    meaningfulMilestones(rows).find((row) => row.milestoneId === id);
  const ids = new Set([...next.form.milestones, ...mine.milestones].map((row) => row.milestoneId));
  let milestonesOverlap = false;
  form = {
    ...form,
    milestones: [...ids].flatMap((id) => {
      const [start, typed, saved] = [before.milestones, mine.milestones, next.form.milestones].map((rows) =>
        JSON.stringify(rowOf(rows, id) ?? null),
      );
      const keepMine = typed !== start;
      if (keepMine && saved !== start && saved !== typed) milestonesOverlap = true;
      const kept = (keepMine ? mine : next.form).milestones.find((row) => row.milestoneId === id);
      return kept === undefined ? [] : [kept];
    }),
  };
  if (milestonesOverlap) overlaps.push({ label: "Milestones", latest: null });

  const items = (rows: readonly DeliverableRow[]) => JSON.stringify(rows.map((row) => trimmedItem(row.item)));
  if (items(mine.deliverables) !== items(before.deliverables)) {
    form = { ...form, deliverables: mine.deliverables };
    const saved = items(next.form.deliverables);
    if (saved !== items(before.deliverables) && saved !== items(mine.deliverables)) {
      overlaps.push({ label: "Deliverables", latest: null });
    }
  }
  return { state: { base: next.base, form }, overlaps };
}

// ---------------------------------------------------------------------------
// Field errors. A field key is a text path, `milestones.<milestoneId>.publicTitle`
// or `deliverables.<rowKey>.<field>`; a list-level error keeps the list name.

export const FORM_ERROR_KEY = "draft";

/** Field errors of one refused draft with the values they were about. */
export interface FieldProblems {
  errors: Readonly<Record<string, string>>;
  values: Readonly<Record<string, string>>;
}

function fieldValues(form: EditorForm): Record<string, string> {
  const values: Record<string, string> = {};
  for (const path of TEXT_FIELD_PATHS) values[path] = textFieldValue(form, path).trim();
  for (const row of form.milestones) {
    values[`milestones.${row.milestoneId}.publicTitle`] = row.publicTitle.trim();
    values[`milestones.${row.milestoneId}.visible`] = String(row.visible);
  }
  for (const row of form.deliverables) {
    for (const [field, value] of Object.entries(trimmedItem(row.item))) values[`deliverables.${row.key}.${field}`] = value;
  }
  return values;
}

/** `draft.deliverables.0.altText` of the refused draft as the key of its field in the form. */
function fieldKey(path: string, draft: ClientJourneyDraft, rowKeys: readonly string[]): string {
  const [root, group, index, field] = path.split(".");
  if (root !== "draft" || group === undefined) return FORM_ERROR_KEY;
  if ((group === "milestones" || group === "deliverables") && index !== undefined && field !== undefined) {
    const row = group === "milestones" ? draft.milestones[Number(index)]?.milestoneId : rowKeys[Number(index)];
    return row === undefined ? group : `${group}.${row}.${field}`;
  }
  const key = path.slice("draft.".length);
  return key in TEXT_FIELD_LABELS || group === "milestones" || group === "deliverables" ? key : FORM_ERROR_KEY;
}

/** First message per field of a `422` about `draft`, whose deliverables carry `rowKeys`. */
export function fieldProblems(
  fieldErrors: FieldErrors,
  refused: { draft: ClientJourneyDraft; rowKeys: readonly string[] },
): FieldProblems {
  const errors: Record<string, string> = {};
  for (const [path, messages] of Object.entries(fieldErrors)) {
    const message = messages?.[0];
    const key = fieldKey(path, refused.draft, refused.rowKeys);
    if (message !== undefined && errors[key] === undefined) errors[key] = message;
  }
  return { errors, values: fieldValues(formOfDraft(refused.draft, refused.rowKeys)) };
}

/** The errors still about what the form shows: editing a field clears its error, removing a row its errors. */
export function openFieldErrors(problems: FieldProblems | null, form: EditorForm): Record<string, string> {
  if (problems === null) return {};
  const values = fieldValues(form);
  return Object.fromEntries(Object.entries(problems.errors).filter(([key]) => values[key] === problems.values[key]));
}
