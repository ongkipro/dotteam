import {
  jobListResponseSchema,
  jobRunResponseSchema,
  type JobName,
  type JobRunResponse,
} from "@dotteam/shared/contracts/jobs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, type ApiError } from "./client";

// Typed TanStack Query hooks over the `owner`-only scheduled-job API
// (TASK-080, `api.jobs`). Any other caller gets `FORBIDDEN`. A run is
// idempotent, so it sends no `Idempotency-Key`.

const JOBS_PATH = "/api/v1/jobs";

export const jobQueryKeys = {
  all: ["jobs"] as const,
};

/** Every job with its latest run. */
export function useJobList() {
  return useQuery({
    queryKey: jobQueryKeys.all,
    queryFn: ({ signal }) => apiRequest(JOBS_PATH, { schema: jobListResponseSchema, signal }),
  });
}

/** Runs one job now and refreshes the job list. */
export function useRunJob() {
  const queryClient = useQueryClient();
  return useMutation<JobRunResponse, ApiError, JobName>({
    mutationFn: (jobName) =>
      apiRequest(`${JOBS_PATH}/${encodeURIComponent(jobName)}/run`, {
        method: "POST",
        json: {},
        schema: jobRunResponseSchema,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: jobQueryKeys.all });
    },
  });
}
