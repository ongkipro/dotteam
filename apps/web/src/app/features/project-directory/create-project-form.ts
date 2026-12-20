import type { OrgRole } from "@dotteam/shared";
import type { FieldErrors as ApiFieldErrors } from "@dotteam/shared/contracts/common";
import type {
  MemberDirectoryItem,
  OwnerMemberDirectoryItem,
} from "@dotteam/shared/contracts/members";
import {
  createProjectRequestSchema,
  type CreateProjectInput,
  type ProjectReportingMode,
} from "@dotteam/shared/contracts/projects";
import type { TeamListItem } from "@dotteam/shared/contracts/teams";
import type { FieldErrors, Resolver } from "react-hook-form";

// "New project" form model (UI-02, TASK-044): the form keeps strings for the
// optional dates, converts to the shared `createProjectRequestSchema` input
// and validates with that schema, so the browser and the Worker apply the
// same rules. Team and owner choices follow the TASK-050 authority rules; the
// Worker re-checks every one of them.

export interface CreateProjectFormValues {
  name: string;
  brief: string;
  teamIds: string[];
  ownerUserId: string;
  /** `YYYY-MM-DD` or empty. */
  startDate: string;
  /** `YYYY-MM-DD` or empty. */
  targetDate: string;
  reportingMode: ProjectReportingMode;
  requiresOwnerApproval: boolean;
}

export type CreateProjectFormField = keyof CreateProjectFormValues;

export const CREATE_PROJECT_FORM_FIELDS: readonly CreateProjectFormField[] = [
  "name",
  "teamIds",
  "ownerUserId",
  "startDate",
  "targetDate",
  "reportingMode",
  "requiresOwnerApproval",
  "brief",
];

/** Roles that may create a project (TASK-050 `authorizeProjectCreation`). */
export const PROJECT_CREATOR_ROLES: readonly OrgRole[] = ["owner", "director", "cto"];

export function canCreateProject(role: OrgRole): boolean {
  return PROJECT_CREATOR_ROLES.includes(role);
}

export function emptyCreateProjectForm(): CreateProjectFormValues {
  return {
    name: "",
    brief: "",
    teamIds: [],
    ownerUserId: "",
    startDate: "",
    targetDate: "",
    reportingMode: "finite",
    requiresOwnerApproval: false,
  };
}

export function toCreateProjectInput(values: CreateProjectFormValues): CreateProjectInput {
  return {
    name: values.name,
    brief: values.brief,
    teamIds: values.teamIds,
    ownerUserId: values.ownerUserId,
    startDate: values.startDate === "" ? null : values.startDate,
    targetDate: values.targetDate === "" ? null : values.targetDate,
    reportingMode: values.reportingMode,
    requiresOwnerApproval: values.requiresOwnerApproval,
  };
}

function isFormField(value: unknown): value is CreateProjectFormField {
  return typeof value === "string" && (CREATE_PROJECT_FORM_FIELDS as readonly string[]).includes(value);
}

/** React Hook Form resolver over the shared create schema (first message per field). */
export const createProjectResolver: Resolver<CreateProjectFormValues> = async (values) => {
  const parsed = createProjectRequestSchema.safeParse(toCreateProjectInput(values));
  if (parsed.success) {
    return { values, errors: {} };
  }
  const errors: FieldErrors<CreateProjectFormValues> = {};
  for (const issue of parsed.error.issues) {
    const [field] = issue.path;
    if (isFormField(field) && errors[field] === undefined) {
      errors[field] = { type: issue.code, message: issue.message };
    }
  }
  return { values: {}, errors };
};

/**
 * Teams the caller may attach: `owner` any team, Director/CTO only the teams
 * they belong to (TASK-050 `authorizeTeamAttachment`).
 */
export function attachableTeams(role: OrgRole, teams: readonly TeamListItem[]): TeamListItem[] {
  if (role === "owner") return [...teams];
  if (role === "director" || role === "cto") return teams.filter((team) => team.isMember);
  return [];
}

/**
 * Members eligible as accountable owner for the chosen teams: the `owner`, or
 * an active Director/CTO in at least one of them (TASK-050
 * `checkAccountableOwnerEligibility`). The `owner`'s directory also lists
 * suspended and removed members; they are never eligible.
 */
export function eligibleOwners<Member extends MemberDirectoryItem | OwnerMemberDirectoryItem>(
  members: readonly Member[],
  teamIds: readonly string[],
): Member[] {
  const chosen = new Set(teamIds);
  return members.filter((member) => {
    if ("status" in member && member.status !== "active") return false;
    if (member.role === "owner") return true;
    if (member.role !== "director" && member.role !== "cto") return false;
    return member.teamIds.some((teamId) => chosen.has(teamId));
  });
}

/** Splits a `422` body into messages per form field and messages for the whole form. */
export function splitServerFieldErrors(fieldErrors: ApiFieldErrors): {
  fields: Partial<Record<CreateProjectFormField, string>>;
  form: string[];
} {
  const fields: Partial<Record<CreateProjectFormField, string>> = {};
  const form: string[] = [];
  for (const [field, messages] of Object.entries(fieldErrors)) {
    if (isFormField(field)) {
      fields[field] = messages.join(" ");
    } else {
      form.push(...messages);
    }
  }
  return { fields, form };
}
