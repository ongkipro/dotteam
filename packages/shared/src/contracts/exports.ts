// Shared export contract (`shared.list-surfaces`, TASK-196; AC-14, DEC-025,
// DEC-040): the request of `POST /api/v1/exports`, whose answer is a CSV file.
// The one export is the project list, for leaders, with the rows of the list
// they see. No `Idempotency-Key`: each call is its own audited download. Web
// session only.
import { z } from "zod";
import { savedViewProjectFiltersSchema, type ListSurface } from "./saved-views";

/** The lists that can be exported. */
export const EXPORT_SURFACES = ["projects"] as const satisfies readonly ListSurface[];
/** Rows of one file; a fixed limit of the server that no request can set. */
export const EXPORT_ROWS_MAX = 5000;

/** `TRANSITION_REJECTED` refinement of an export (`reason` in the envelope). */
export const EXPORT_REJECTION_REASONS = {
  /** More than `EXPORT_ROWS_MAX` rows match the filters. */
  tooLarge: "EXPORT_TOO_LARGE",
} as const;
export type ExportRejectionReason = (typeof EXPORT_REJECTION_REASONS)[keyof typeof EXPORT_REJECTION_REASONS];

/** `POST /api/v1/exports`: the filters on screen, as a saved view holds them. */
export const exportCreateRequestSchema = z.strictObject({
  surface: z.enum(EXPORT_SURFACES, "Only the project list can be exported."),
  filters: savedViewProjectFiltersSchema,
});
export type ExportCreateRequest = z.output<typeof exportCreateRequestSchema>;
