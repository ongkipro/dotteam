import {
  baselineCommandResponseSchema,
  baselineListResponseSchema,
  milestoneCommandResponseSchema,
  milestoneListResponseSchema,
  periodKpiCommandResponseSchema,
  type BaselineCommandResponse,
  type CreateBaselineInput,
  type CreatePeriodKpiInput,
  type MilestoneCommandResponse,
  type PeriodKpiCommandResponse,
  type UpdateMilestoneTasksInput,
  type UpdatePeriodKpiInput,
} from "@dotteam/shared/contracts/milestones";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, type ApiError } from "./client";
import { projectQueryKeys } from "./projects";

// Typed TanStack Query hooks over the project-plan API (TASK-081,
// `api.milestones`): baselines, milestones with progress, verification, task
// links and retainer period KPIs. Responses are validated against the shared
// contract; failures arrive as `ApiError`. A successful write refreshes the
// plan reads and the project list, detail, summary and health.

function projectPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}`;
}

export const projectPlanQueryKeys = {
  all: (projectId: string) => ["project-plan", projectId] as const,
  milestones: (projectId: string) => ["project-plan", projectId, "milestones"] as const,
  baselines: (projectId: string) => ["project-plan", projectId, "baselines"] as const,
};

/** Progress report, next milestone and the current baseline's milestones. */
export function useProjectMilestones(projectId: string) {
  return useQuery({
    queryKey: projectPlanQueryKeys.milestones(projectId),
    queryFn: ({ signal }) =>
      apiRequest(`${projectPath(projectId)}/milestones`, { schema: milestoneListResponseSchema, signal }),
  });
}

/** Every immutable baseline version, newest first. */
export function useProjectBaselines(projectId: string) {
  return useQuery({
    queryKey: projectPlanQueryKeys.baselines(projectId),
    queryFn: ({ signal }) =>
      apiRequest(`${projectPath(projectId)}/baselines`, { schema: baselineListResponseSchema, signal }),
  });
}

export interface PlanWriteVariables<Input> {
  projectId: string;
  input: Input;
  /** One key per open dialog, reused on every retry of that dialog. */
  idempotencyKey: string;
}

function usePlanRefresh() {
  const queryClient = useQueryClient();
  return (projectId: string) =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: projectPlanQueryKeys.all(projectId) }),
      queryClient.invalidateQueries({ queryKey: projectQueryKeys.all }),
    ]);
}

/** `POST .../baselines`: `v1`, or a revision with a reason. */
export function useCreateBaseline() {
  const refresh = usePlanRefresh();
  return useMutation<BaselineCommandResponse, ApiError, PlanWriteVariables<CreateBaselineInput>>({
    mutationFn: ({ projectId, input, idempotencyKey }) =>
      apiRequest(`${projectPath(projectId)}/baselines`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: baselineCommandResponseSchema,
      }),
    onSuccess: (_response, variables) => refresh(variables.projectId),
  });
}

/** `POST .../milestones/:milestoneId/verify`. */
export function useVerifyMilestone() {
  const refresh = usePlanRefresh();
  return useMutation<
    MilestoneCommandResponse,
    ApiError,
    PlanWriteVariables<{ expectedVersion: number }> & { milestoneId: string }
  >({
    mutationFn: ({ projectId, milestoneId, input, idempotencyKey }) =>
      apiRequest(`${projectPath(projectId)}/milestones/${encodeURIComponent(milestoneId)}/verify`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: milestoneCommandResponseSchema,
      }),
    onSuccess: (_response, variables) => refresh(variables.projectId),
  });
}

/** `PUT .../milestones/:milestoneId/tasks`: link and unlink up to 25 tasks each. */
export function useUpdateMilestoneTasks() {
  const refresh = usePlanRefresh();
  return useMutation<
    MilestoneCommandResponse,
    ApiError,
    PlanWriteVariables<UpdateMilestoneTasksInput> & { milestoneId: string }
  >({
    mutationFn: ({ projectId, milestoneId, input, idempotencyKey }) =>
      apiRequest(`${projectPath(projectId)}/milestones/${encodeURIComponent(milestoneId)}/tasks`, {
        method: "PUT",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: milestoneCommandResponseSchema,
      }),
    onSuccess: (_response, variables) => refresh(variables.projectId),
  });
}

/** `POST .../period-kpis` (retainer projects). */
export function useCreatePeriodKpi() {
  const refresh = usePlanRefresh();
  return useMutation<PeriodKpiCommandResponse, ApiError, PlanWriteVariables<CreatePeriodKpiInput>>({
    mutationFn: ({ projectId, input, idempotencyKey }) =>
      apiRequest(`${projectPath(projectId)}/period-kpis`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: periodKpiCommandResponseSchema,
      }),
    onSuccess: (_response, variables) => refresh(variables.projectId),
  });
}

/** `PATCH .../period-kpis/:kpiId`; `actual: null` reads `"Unknown"`. */
export function useUpdatePeriodKpi() {
  const refresh = usePlanRefresh();
  return useMutation<
    PeriodKpiCommandResponse,
    ApiError,
    PlanWriteVariables<UpdatePeriodKpiInput> & { kpiId: string }
  >({
    mutationFn: ({ projectId, kpiId, input, idempotencyKey }) =>
      apiRequest(`${projectPath(projectId)}/period-kpis/${encodeURIComponent(kpiId)}`, {
        method: "PATCH",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: periodKpiCommandResponseSchema,
      }),
    onSuccess: (_response, variables) => refresh(variables.projectId),
  });
}
