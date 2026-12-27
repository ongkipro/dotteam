import type { OrgRole } from "@dotteam/shared";

// Settings sub-navigation definitions (`ui.settings-nav`, TASK-052, TASK-130,
// TASK-131). Kept free of React and router imports so `shell-nav-registry` unit
// tests and the shell navigation registry can resolve role-scoped destinations
// directly.

export interface SettingsSection {
  id: "members" | "teams" | "integrations" | "activity";
  label: string;
  to:
    | "/app/settings/members"
    | "/app/settings/teams"
    | "/app/settings/integrations"
    | "/app/settings/activity";
  roles: readonly OrgRole[];
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "members", label: "Members", to: "/app/settings/members", roles: ["owner"] },
  { id: "teams", label: "Teams", to: "/app/settings/teams", roles: ["owner"] },
  {
    id: "integrations",
    label: "Integrations",
    to: "/app/settings/integrations",
    roles: ["owner", "director", "cto"],
  },
  {
    id: "activity",
    label: "Activity",
    to: "/app/settings/activity",
    roles: ["owner", "director", "cto"],
  },
];

/** Settings sections `role` may open, in tab order. */
export function settingsSectionsFor(role: OrgRole): readonly SettingsSection[] {
  return SETTINGS_SECTIONS.filter((section) => section.roles.includes(role));
}

/** First settings path `role` may open, or `null` when the role has no settings access. */
export function firstSettingsPathFor(role: OrgRole): SettingsSection["to"] | null {
  return settingsSectionsFor(role)[0]?.to ?? null;
}
