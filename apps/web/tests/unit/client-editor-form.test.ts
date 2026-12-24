import {
  emptyClientJourneyDraft,
  type ClientDraftDeliverable,
  type ClientJourneyDraft,
} from "@dotteam/shared/contracts/client-journey";
import { describe, expect, it } from "vitest";
import {
  afterSave,
  draftOfForm,
  editorStateOf,
  fieldProblems,
  followSavedDraft,
  hasUnsavedChanges,
  isBehind,
  mergeLatestDraft,
  openFieldErrors,
  withTextField,
  type EditorState,
} from "../../src/app/features/client-editor/editor-form";

// Form state of the UI-10 publication editor (TASK-103): saving, following
// and merging the shared draft without losing typed text, and server field
// errors at their rows.

const fileItem = (fileRevisionId: string, title = "Title", altText = "Alt"): ClientDraftDeliverable => ({
  kind: "file",
  fileRevisionId,
  title,
  altText,
});

function draft(patch: Partial<ClientJourneyDraft> = {}): ClientJourneyDraft {
  return {
    ...emptyClientJourneyDraft(),
    headline: "Launch on track",
    milestones: [{ milestoneId: "m1", publicTitle: "Design", visible: true }],
    deliverables: [fileItem("r1", "One"), fileItem("r2", "Two")],
    ...patch,
  };
}

const typed = (state: EditorState, path: Parameters<typeof withTextField>[1], value: string): EditorState => ({
  ...state,
  form: withTextField(state.form, path, value),
});

describe("editor form", () => {
  it("round-trips a saved draft unchanged", () => {
    const saved = draft({
      nextAction: { owner: "client", text: "Approve", dueDate: "2027-01-20" },
      reportingPeriod: { start: "2027-01-01", end: "2027-01-31" },
    });
    const state = editorStateOf({ draft: saved, version: 3 });
    expect(draftOfForm(state.form)).toEqual(saved);
    expect(hasUnsavedChanges(state)).toBe(false);
  });

  it("trims like the API and treats an untitled hidden milestone as no row", () => {
    const state = editorStateOf({ draft: draft(), version: 1 });
    const padded = typed(state, "headline", "  Launch on track ");
    padded.form.milestones = [...padded.form.milestones, { milestoneId: "m2", publicTitle: " ", visible: false }];
    expect(hasUnsavedChanges(padded)).toBe(false);
    expect(draftOfForm(padded.form).headline).toBe("Launch on track");
    expect(draftOfForm(padded.form).milestones).toHaveLength(1);
  });

  it("sends a half-filled reporting period so the API can refuse it", () => {
    const state = typed(editorStateOf({ draft: draft(), version: 1 }), "reportingPeriod.start", "2027-01-01");
    expect(draftOfForm(state.form).reportingPeriod).toEqual({ start: "2027-01-01", end: "" });
  });
});

describe("following the saved draft", () => {
  const start = editorStateOf({ draft: draft(), version: 1 });

  it("moves only the version when a publish bumped it, keeping unsaved text", () => {
    const next = followSavedDraft(typed(start, "objective", "typed"), { draft: draft(), version: 2 });
    expect(next.base.version).toBe(2);
    expect(next.form.objective).toBe("typed");
  });

  it("takes a newer draft over when nothing is unsaved", () => {
    const next = followSavedDraft(start, { draft: draft({ headline: "Newer" }), version: 2 });
    expect(next.form.headline).toBe("Newer");
    expect(next.base.version).toBe(2);
  });

  it("keeps the state and reports the conflict when text is unsaved", () => {
    const mine = typed(start, "objective", "typed");
    const saved = { draft: draft({ headline: "Newer" }), version: 2 };
    expect(followSavedDraft(mine, saved)).toBe(mine);
    expect(isBehind(mine, saved)).toBe(true);
  });

  it("ignores an older answer", () => {
    const state = editorStateOf({ draft: draft(), version: 5 });
    expect(followSavedDraft(state, { draft: draft({ headline: "Old" }), version: 4 })).toBe(state);
  });

  it("keeps text typed while a save ran as unsaved", () => {
    const sent = typed(start, "objective", "sent");
    const during = typed(sent, "objective", "sent and more");
    const keys = sent.form.deliverables.map((row) => row.key);
    const after = afterSave(during, { draft: draftOfForm(sent.form), version: 2 }, keys);
    expect(after.form.objective).toBe("sent and more");
    expect(hasUnsavedChanges(after)).toBe(true);
    expect(hasUnsavedChanges(afterSave(sent, { draft: draftOfForm(sent.form), version: 2 }, keys))).toBe(false);
  });
});

describe("loading the latest draft", () => {
  const start = editorStateOf({ draft: draft(), version: 1 });

  it("keeps every typed field and takes the rest from the saved draft", () => {
    const { state, overlaps } = mergeLatestDraft(typed(start, "objective", "mine"), {
      draft: draft({ headline: "Theirs" }),
      version: 2,
    });
    expect(state.form.objective).toBe("mine");
    expect(state.form.headline).toBe("Theirs");
    expect(state.base.version).toBe(2);
    expect(overlaps).toEqual([]);
    expect(hasUnsavedChanges(state)).toBe(true);
  });

  it("keeps typed text on a shared field and names the other version", () => {
    const { state, overlaps } = mergeLatestDraft(typed(start, "headline", "Mine"), {
      draft: draft({ headline: "Theirs" }),
      version: 2,
    });
    expect(state.form.headline).toBe("Mine");
    expect(overlaps).toEqual([{ label: "Headline", latest: "Theirs" }]);
  });

  it("merges milestones by row", () => {
    const mine: EditorState = {
      ...start,
      form: { ...start.form, milestones: [{ milestoneId: "m1", publicTitle: "Mine", visible: true }] },
    };
    const theirs = draft({
      milestones: [
        { milestoneId: "m1", publicTitle: "Theirs", visible: true },
        { milestoneId: "m2", publicTitle: "Build", visible: true },
      ],
    });
    const { state, overlaps } = mergeLatestDraft(mine, { draft: theirs, version: 2 });
    expect(state.form.milestones.map((row) => row.publicTitle)).toEqual(["Mine", "Build"]);
    expect(overlaps).toEqual([{ label: "Milestones", latest: null }]);
  });

  it("keeps a changed deliverable list, and otherwise takes the saved one", () => {
    const removed: EditorState = { ...start, form: { ...start.form, deliverables: start.form.deliverables.slice(1) } };
    const theirs = { draft: draft({ deliverables: [fileItem("r9")] }), version: 2 };
    const kept = mergeLatestDraft(removed, theirs);
    expect(draftOfForm(kept.state.form).deliverables).toEqual([fileItem("r2", "Two")]);
    expect(kept.overlaps).toEqual([{ label: "Deliverables", latest: null }]);
    expect(draftOfForm(mergeLatestDraft(start, theirs).state.form).deliverables).toEqual([fileItem("r9")]);
  });
});

describe("field errors", () => {
  const state = editorStateOf({ draft: draft(), version: 1 });
  const rowKeys = state.form.deliverables.map((row) => row.key);
  const refused = { draft: draftOfForm(state.form), rowKeys };

  it("puts each dotted path at its field, row or the form", () => {
    const { errors } = fieldProblems(
      {
        "draft.latestUpdate.summary": ["Enter a summary for the update.", "second"],
        "draft.milestones.0.publicTitle": ["Enter a title."],
        "draft.deliverables.1.altText": ["Describe the image."],
        "draft.deliverables": ["Too many."],
        draft: ["Too long."],
      },
      refused,
    );
    expect(errors).toEqual({
      "latestUpdate.summary": "Enter a summary for the update.",
      "milestones.m1.publicTitle": "Enter a title.",
      [`deliverables.${rowKeys[1]}.altText`]: "Describe the image.",
      deliverables: "Too many.",
      draft: "Too long.",
    });
  });

  it("stays with its row after an earlier row is removed, and clears once its own field is edited", () => {
    const problems = fieldProblems({ "draft.deliverables.1.altText": ["Describe the image."] }, refused);
    const key = `deliverables.${rowKeys[1]}.altText`;
    const removed = { ...state.form, deliverables: state.form.deliverables.slice(1) };
    expect(openFieldErrors(problems, removed)).toEqual({ [key]: "Describe the image." });
    expect(openFieldErrors(problems, withTextField(state.form, "headline", "Other"))).toHaveProperty([key]);
    const edited = {
      ...state.form,
      deliverables: state.form.deliverables.map((row) => ({ ...row, item: fileItem("r2", "Two", "A poster") })),
    };
    expect(openFieldErrors(problems, edited)).toEqual({});
    expect(openFieldErrors(problems, { ...state.form, deliverables: state.form.deliverables.slice(0, 1) })).toEqual({});
  });
});
