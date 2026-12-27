import { useConversationCapabilities } from "../../api/conversations";
import type { ShellFeature } from "./nav-registry";

const NONE: ReadonlySet<ShellFeature> = new Set();
const ROOMS: ReadonlySet<ShellFeature> = new Set<ShellFeature>(["rooms"]);

/** Server flags of the shell's destinations: none while they load, and none after a failed read (`HM-R5`). */
export function useShellFeatures(): ReadonlySet<ShellFeature> {
  const { data, isError } = useConversationCapabilities();
  return !isError && data?.rooms === true ? ROOMS : NONE;
}
