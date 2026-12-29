import type { FieldErrors } from "@dotteam/shared/contracts/common";
import type {
  WorkflowDraftStep,
  WorkflowLinkedDocument,
  WorkflowStep,
  WorkflowStepPublish,
} from "@dotteam/shared/contracts/workflows";
import { sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import { visibilitySqlToDrizzle } from "../permissions/project-visibility-sql";
import { documentDraftReadableSql, documentReadableSql } from "../permissions/scope-visibility-sql";
import { UNKNOWN_FIELD_MESSAGE } from "../projects/project-create";
import { addFieldError, emptyFieldErrors } from "../updates/update-request";

// Steps of a workflow template (TASK-139, FR-08, AC-10, `KP-R1`): how a draft
// and a published version store them, what a reader gets, and which linked
// document that reader may open. A run shows its pinned steps through the same
// functions (TASK-140).

/** One entry of `workflow.draft_steps_json`: the published form, whose texts may still be empty. */
export type StoredDraftStep = WorkflowStepPublish;

export function parseDraftSteps(draftStepsJson: string): StoredDraftStep[] {
  return JSON.parse(draftStepsJson) as StoredDraftStep[];
}

export interface VersionStepRow {
  step_key: string;
  title: string;
  instructions: string;
  expected_output: string;
  evidence_rule: WorkflowStep["evidenceRule"];
  checklist_json: string;
  approver_roles_json: string;
  due_in_days: number | null;
  doc_id: string | null;
}

/** The steps of one published version, in their order. */
export function versionStepsSql(workflowId: string, version: SQL): SQL {
  return sql`SELECT "step"."step_key", "step"."title", "step"."instructions", "step"."expected_output", "step"."evidence_rule",
      "step"."checklist_json", "step"."approver_roles_json", "step"."due_in_days", "step"."doc_id"
    FROM "workflow_version_step" AS "step"
    WHERE "step"."workflow_id" = ${workflowId} AND "step"."version" = ${version} ORDER BY "step"."position"`;
}

export interface OpenDocumentRow {
  id: string;
  title: string;
}

/**
 * The documents of `ids`, a one-column SELECT, that `actorId` can open now;
 * none while `knowledge` is off. The title is that of the published version for
 * somebody who may not read the draft.
 */
export function openDocumentsSql(actorId: string, ids: SQL): SQL {
  const actor = { sql: "?", params: [actorId] };
  return sql`SELECT "linked"."id",
      CASE WHEN ${visibilitySqlToDrizzle(documentDraftReadableSql("linked", actor, "drafter"))}
        THEN "linked"."title" ELSE "shown"."title" END AS "title"
    FROM "document" AS "linked"
    LEFT JOIN "document_publication" AS "shown"
      ON "shown"."document_id" = "linked"."id" AND "shown"."version" = "linked"."published_version"
    WHERE "linked"."id" IN (${ids})
      AND EXISTS (SELECT 1 FROM "workspace_module" AS "gate" WHERE "gate"."id" = 'knowledge' AND "gate"."enabled" = 1)
      AND ${visibilitySqlToDrizzle(documentReadableSql("linked", actor, "reader"))}`;
}

/** Titles by document id. */
export type OpenDocuments = ReadonlyMap<string, string>;
export const openDocumentsOf = (rows: readonly OpenDocumentRow[]): OpenDocuments =>
  new Map(rows.map(({ id, title }) => [id, title]));

function linkedDocumentView(documentId: string | null, documents: OpenDocuments): WorkflowLinkedDocument {
  if (documentId === null) {
    return null;
  }
  const title = documents.get(documentId);
  return title === undefined ? { state: "restricted" } : { state: "readable", documentId, title };
}

/** A published step as a reader who can open `documents` gets it. */
export function versionStepView(row: VersionStepRow, documents: OpenDocuments): WorkflowStep {
  return {
    stepKey: row.step_key,
    title: row.title,
    instructions: row.instructions,
    expectedOutput: row.expected_output,
    evidenceRule: row.evidence_rule,
    checklist: JSON.parse(row.checklist_json) as WorkflowStep["checklist"],
    approverRoles: JSON.parse(row.approver_roles_json) as WorkflowStep["approverRoles"],
    dueInDays: row.due_in_days,
    linkedDocument: linkedDocumentView(row.doc_id, documents),
  };
}

/** A step of the draft as a scope leader who can open `documents` gets it. */
export function draftStepView(step: StoredDraftStep, documents: OpenDocuments): WorkflowDraftStep {
  return { ...step, linkedDocument: linkedDocumentView(step.linkedDocument?.documentId ?? null, documents) };
}

/** The problems of a list of steps as `draftSteps.<n>.<field>`, where `n` counts from 0; one of the whole list as `draftSteps`. */
export function stepFieldErrors(issues: readonly z.core.$ZodIssue[]): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  for (const issue of issues) {
    const field = ["draftSteps", ...issue.path.slice(0, 2).map(String)].join(".");
    addFieldError(fieldErrors, field, issue.code === "unrecognized_keys" ? UNKNOWN_FIELD_MESSAGE : issue.message);
  }
  return fieldErrors;
}
