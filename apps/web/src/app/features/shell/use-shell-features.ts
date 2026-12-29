import { useConversationCapabilities } from "../../api/conversations";
import { useModules } from "../../api/modules";
import type { ShellFeature } from "./nav-registry";

/** Server flags and modules of the shell's destinations: none while they load, and none after a failed read (`HM-R5`). */
export function useShellFeatures(): ReadonlySet<ShellFeature> {
  const { data, isError } = useConversationCapabilities();
  const modules = useModules();
  const features = new Set<ShellFeature>(modules.state === "known" ? modules.enabled : []);
  if (!isError && data?.rooms === true) features.add("rooms");
  return features;
}
