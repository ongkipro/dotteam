import {
  SEED_PERSONAS,
  SEED_PROJECTS,
  SEED_TEAMS,
  type SeedPersona,
  type SeedPersonaKey,
  type SeedProject,
} from "../../../src/lib/dev-seed/seed-dataset";
import { E2E_SEED_PASSWORD } from "./seed-credentials";
import type { Persona } from "./session-personas";

// Seeded personas for browser suites (TASK-041 `seed-*` helpers).
// `prepare-state.mjs` seeds the synthetic workspace into the fresh e2e state
// after bootstrapping the owner (`OWNER_PERSONA`), so these members, the
// Delivery, Engineering, Ops and Design teams, the `draft` Batch 01 projects
// and the TASK-085 Delivery+Design and Design coordination projects (active,
// on hold, retainer; the dedicated `draft` "Design Intake Backlog" is the
// newest) exist before the first suite. Sign them in with `signInPersona` or
// `openPersonaApi`.

export interface SeedE2ePersona extends Persona {
  key: SeedPersonaKey;
  status: SeedPersona["status"];
  /** Team names the persona belongs to. */
  teams: string[];
}

const TEAM_NAMES = new Map(SEED_TEAMS.map((seedTeam) => [seedTeam.key, seedTeam.name]));

function teamNames(keys: readonly SeedPersona["teams"][number][]): string[] {
  return keys.map((key) => TEAM_NAMES.get(key) ?? key);
}

/** Every seed persona by key; the suspended Ops Director cannot sign in. */
export const SEED_E2E_PERSONAS: Readonly<Record<SeedPersonaKey, SeedE2ePersona>> = Object.freeze(
  Object.fromEntries(
    SEED_PERSONAS.map((persona) => [
      persona.key,
      {
        key: persona.key,
        email: persona.email,
        name: persona.name,
        password: E2E_SEED_PASSWORD,
        role: persona.role,
        status: persona.status,
        teams: teamNames(persona.teams),
      },
    ]),
  ) as Record<SeedPersonaKey, SeedE2ePersona>,
);

/** Seeded project names an active persona sees (owned, or in one of its teams); none when suspended. */
export function seedProjectNamesVisibleTo(key: SeedPersonaKey): string[] {
  const persona = SEED_PERSONAS.find((candidate) => candidate.key === key);
  if (persona === undefined || persona.status !== "active") {
    return [];
  }
  return SEED_PROJECTS.filter(
    (seedProject: SeedProject) =>
      seedProject.owner === key || seedProject.teams.some((teamKey) => persona.teams.includes(teamKey)),
  ).map((seedProject) => seedProject.name);
}

/** Every seeded project name (what `OWNER_PERSONA` sees). */
export const SEED_PROJECT_NAMES: readonly string[] = Object.freeze(
  SEED_PROJECTS.map((seedProject) => seedProject.name),
);
