import { Hono } from "hono";
import type { WorkerEnv } from "./auth";
import { unfinishedRoute, withModule } from "./module-gate";

// Document routes (TASK-137), mounted at `/api/v1` after the member gate. Every
// handler is wrapped by `withModule("knowledge", ...)`; none calls `use()`. A
// route that still has `unfinishedRoute` answers the neutral `404`; its task
// replaces that handler here.

export const documentsApi = new Hono<WorkerEnv>();

export const DOCUMENTS_PATH = "/documents" as const;
export const DOCUMENT_PATH = "/documents/:documentId" as const;
export const DOCUMENT_VERSION_PATH = "/documents/:documentId/versions/:version" as const;
export const DOCUMENT_REVISIONS_PATH = "/documents/:documentId/revisions" as const;
export const DOCUMENT_REVISION_PATH = "/documents/:documentId/revisions/:revision" as const;
export const DOCUMENT_PUBLISH_PATH = "/documents/:documentId/publish" as const;
export const DOCUMENT_RESTORE_PATH = "/documents/:documentId/restore" as const;
export const DOCUMENT_ARCHIVE_PATH = "/documents/:documentId/archive" as const;
export const DOCUMENT_UNARCHIVE_PATH = "/documents/:documentId/unarchive" as const;
export const DOCUMENT_TASKS_PATH = "/documents/:documentId/tasks" as const;
export const DOCUMENT_TASK_PATH = "/documents/:documentId/tasks/:taskId" as const;
export const DOCUMENT_ATTACHMENTS_PATH = "/documents/:documentId/attachments" as const;
export const DOCUMENT_ATTACHMENT_PATH = "/documents/:documentId/attachments/:attachmentId" as const;

documentsApi.get(DOCUMENTS_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.post(DOCUMENTS_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.get(DOCUMENT_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.patch(DOCUMENT_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.get(DOCUMENT_VERSION_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.get(DOCUMENT_REVISIONS_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.post(DOCUMENT_REVISIONS_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.get(DOCUMENT_REVISION_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.post(DOCUMENT_PUBLISH_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.post(DOCUMENT_RESTORE_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.post(DOCUMENT_ARCHIVE_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.post(DOCUMENT_UNARCHIVE_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.post(DOCUMENT_TASKS_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.delete(DOCUMENT_TASK_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.post(DOCUMENT_ATTACHMENTS_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.delete(DOCUMENT_ATTACHMENT_PATH, withModule("knowledge", unfinishedRoute));
