import { MEMBER_ROLES } from "@dotteam/shared/contracts/members";
import * as documents from "@dotteam/shared/contracts/documents";
import * as modules from "@dotteam/shared/contracts/modules";
import * as scopes from "@dotteam/shared/contracts/resource-scope";
import * as runs from "@dotteam/shared/contracts/workflow-runs";
import * as workflows from "@dotteam/shared/contracts/workflows";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { accepts, issuePaths, person } from "../helpers/process-contract-fixture";

// TASK-195: scopes, pickers and the module registry.

const project = { scopeType: "project", projectId: "project-1" };
const team = { scopeType: "team", teamId: "team-1" };
const organization = { scopeType: "organization" };

describe("frozen names and limits", () => {
  it("keeps every enum and limit", () => {
    expect(scopes.RESOURCE_SCOPE_TYPES).toEqual(["project", "team", "organization"]);
    expect(scopes.RESOURCE_SCOPE_ID_MAX_LENGTH).toBe(128);
    expect(scopes.RESOURCE_SCOPE_NAME_MAX_LENGTH).toBe(120);
    expect(scopes.RESOURCE_SCOPE_NAME_NORMALIZED_MAX_LENGTH).toBe(480);
    expect(scopes.RESOURCE_SCOPE_SEARCH_MAX_LENGTH).toBe(120);
    expect(scopes.RESOURCE_SCOPE_LIST_MAX).toBe(50);
    expect(modules.MODULE_REGISTRY_IDS).toEqual(["knowledge", "workflows", "clients", "requests"]);
    expect(modules.MODULE_REGISTRY_ID_MAX_LENGTH).toBe(40);
    for (const id of modules.MODULE_REGISTRY_IDS) expect(id).toMatch(/^[a-z_]{1,40}$/);
  });
});

describe("scope of a record", () => {
  const BODIES: [string, z.ZodType, (scope: object) => object][] = [
    ["the scope itself", scopes.resourceScopeSchema, (scope) => scope],
    ["a new document", documents.documentCreateRequestSchema, (scope) => ({ scope, title: "Handbook", bodyMarkdown: "" })],
    ["a new run", runs.workflowRunCreateRequestSchema, (scope) => ({ scope, workflowId: "workflow-1", workflowVersion: 1, name: "Run" })],
    ["a new template", workflows.workflowCreateRequestSchema, (scope) => ({ scope, name: "Onboarding" })],
  ];

  it.each(BODIES)("carries only the id of its own type in %s", (name, schema, build) => {
    const takesProject = name !== "a new template";
    expect(accepts(schema, build(project))).toBe(takesProject);
    expect(accepts(schema, build(team))).toBe(true);
    expect(accepts(schema, build(organization))).toBe(true);
    for (const scope of [
      { ...project, teamId: "team-1" },
      { ...team, projectId: "project-1" },
      { scopeType: "project", teamId: "team-1" },
      { scopeType: "team", projectId: "project-1" },
      { ...organization, teamId: "team-1" },
      { ...organization, projectId: "project-1" },
      { ...organization, organizationId: "organization-1" },
      { scopeType: "project" },
      { scopeType: "team" },
      { scopeType: "business_unit", teamId: "team-1" },
      { teamId: "team-1" },
      {},
    ]) {
      expect(accepts(schema, build(scope)), JSON.stringify(scope)).toBe(false);
    }
  });

  it("labels a template never as one of a project", () => {
    const label = { scopeType: "project", project: { id: "project-1", name: "Site" } };
    expect(accepts(scopes.resourceScopeLabelSchema, label)).toBe(true);
    expect(accepts(workflows.workflowScopeLabelSchema, label)).toBe(false);
  });

  it.each([
    ["any record", scopes.resourceScopeLabelSchema],
    ["a template", workflows.workflowScopeLabelSchema],
  ] as [string, z.ZodType][])("carries exactly the name of its own type in the label of %s", (_, schema) => {
    const named = { team: { id: "team-1", name: "Studio" }, project: { id: "project-1", name: "Site" } };
    expect(accepts(schema, { scopeType: "team", team: named.team })).toBe(true);
    for (const label of [
      { scopeType: "team" },
      { scopeType: "project" },
      { scopeType: "team", project: named.project },
      { scopeType: "project", team: named.team },
      { scopeType: "team", ...named },
      { scopeType: "project", ...named },
      { scopeType: "organization", team: named.team },
      { scopeType: "organization", project: named.project },
    ]) {
      expect(accepts(schema, label), JSON.stringify(label)).toBe(false);
    }
  });

  it.each([
    ["people", scopes.resourceScopePeopleQuerySchema],
    ["the outline", documents.documentOutlineQuerySchema],
  ] as [string, z.ZodType][])("is complete in the query of %s", (_, schema) => {
    for (const query of [project, team, organization]) expect(accepts(schema, query)).toBe(true);
    expect(issuePaths(schema, {})).toHaveProperty("scopeType");
    expect(issuePaths(schema, { scopeType: "team" })).toEqual({ teamId: ["Choose a team."] });
    expect(issuePaths(schema, { scopeType: "project" })).toEqual({ projectId: ["Choose a project."] });
    expect(issuePaths(schema, { ...project, teamId: "team-1" })).toHaveProperty("teamId");
    expect(issuePaths(schema, { ...team, projectId: "project-1" })).toHaveProperty("projectId");
    expect(issuePaths(schema, { ...organization, teamId: "team-1" })).toHaveProperty("teamId");
    expect(issuePaths(schema, { ...organization, projectId: "project-1" })).toHaveProperty("projectId");
  });

  it("is a filter in the lists, where an id goes only with its own type", () => {
    for (const schema of [workflows.workflowListQuerySchema, runs.workflowRunListQuerySchema]) {
      for (const query of [{}, team, { scopeType: "team" }, organization]) expect(accepts(schema, query)).toBe(true);
      expect(issuePaths(schema, { teamId: "team-1" })).toHaveProperty("teamId");
      expect(issuePaths(schema, { ...organization, teamId: "team-1" })).toHaveProperty("teamId");
    }
    expect(accepts(runs.workflowRunListQuerySchema, project)).toBe(true);
    expect(accepts(runs.workflowRunListQuerySchema, { scopeType: "project" })).toBe(true);
    expect(issuePaths(runs.workflowRunListQuerySchema, { projectId: "project-1" })).toHaveProperty("projectId");
    expect(issuePaths(runs.workflowRunListQuerySchema, { ...team, projectId: "project-1" })).toHaveProperty("projectId");
    expect(issuePaths(runs.workflowRunListQuerySchema, { ...project, teamId: "team-1" })).toHaveProperty("teamId");
    expect(issuePaths(runs.workflowRunListQuerySchema, { ...organization, projectId: "project-1" })).toHaveProperty("projectId");
    for (const scope of [{}, team, organization]) {
      expect(accepts(workflows.workflowListQuerySchema, { ...scope, projectId: "project-1" }), JSON.stringify(scope)).toBe(false);
    }
    expect(accepts(workflows.workflowListQuerySchema, project)).toBe(false);
    expect(accepts(workflows.workflowListQuerySchema, { scopeType: "project" })).toBe(false);
  });
});

describe("pickers", () => {
  const options = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ id: `id-${index}`, name: "Studio", canLead: false, acceptsWrites: true }));
  const list = (change: object) => ({ ok: true, organization: null, teams: [], projects: [], truncated: true, ...change });

  it("lists at most 50 teams and 50 projects", () => {
    expect(accepts(scopes.resourceScopeListResponseSchema, list({ teams: options(50), projects: options(50) }))).toBe(true);
    expect(accepts(scopes.resourceScopeListResponseSchema, list({ teams: options(51) }))).toBe(false);
    expect(accepts(scopes.resourceScopeListResponseSchema, list({ projects: options(51) }))).toBe(false);
  });

  it("shows a person with every role and never with an email", () => {
    for (const role of MEMBER_ROLES) expect(accepts(scopes.resourceScopeMemberSchema, { ...person, role })).toBe(true);
    expect(accepts(scopes.resourceScopeMemberSchema, { ...person, role: "client" })).toBe(false);
    expect(accepts(scopes.resourceScopeMemberSchema, { ...person, role: "staff", email: "ayu@example.test" })).toBe(false);
  });
});

describe("module registry", () => {
  it("names only known modules, each once", () => {
    const enabled = (ids: string[]) => accepts(modules.moduleRegistryResponseSchema, { ok: true, enabled: ids });
    expect(enabled([...modules.MODULE_REGISTRY_IDS])).toBe(true);
    expect(enabled(["knowledge", "knowledge"])).toBe(false);
    expect(enabled(["finance"])).toBe(false);
    const entry = { id: "clients", enabled: true, version: 1 };
    const settings = (entries: object[]) => accepts(modules.moduleRegistrySettingsResponseSchema, { ok: true, modules: entries });
    expect(settings([entry, { ...entry, id: "requests", enabled: false }])).toBe(true);
    expect(settings([entry, { ...entry, enabled: false }])).toBe(false);
    expect(settings([{ ...entry, version: 0 }])).toBe(false);
  });

  it("switches with a boolean", () => {
    for (const enabled of ["true", 1, null, undefined]) {
      expect(issuePaths(modules.moduleRegistrySwitchRequestSchema, { enabled, expectedVersion: 1 })).toHaveProperty("enabled");
    }
  });
});
