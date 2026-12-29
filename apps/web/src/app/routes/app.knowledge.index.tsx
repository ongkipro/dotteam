import { RESOURCE_SCOPE_TYPES } from "@dotteam/shared/contracts/resource-scope";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ModulePage } from "../features/shell/module-page";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** The place whose documents are listed; the project menu opens the page with its project chosen. */
const knowledgeSearchSchema = z.object({
  scopeType: z.enum(RESOURCE_SCOPE_TYPES).optional().catch(undefined),
  teamId: z.string().optional().catch(undefined),
  projectId: z.string().optional().catch(undefined),
});

/** `/app/knowledge`: the document library. Its page (TASK-143) takes the place of the child. */
export const Route = createFileRoute("/app/knowledge/")({
  validateSearch: knowledgeSearchSchema,
  component: () => (
    <ModulePage module="knowledge">
      <ShellNotAvailableYet />
    </ModulePage>
  ),
});
