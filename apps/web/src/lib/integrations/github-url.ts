import { githubUrlSchema } from "@dotteam/shared/contracts/github-evidence";

// Link allowlist of GitHub evidence (AC-18, `B05-L1-07`), one rule for the
// webhook that stores a link (TASK-128), the task read and the task detail
// that renders it (TASK-129). Pure, so the web client can use it too.

/** The normalized link when it points below `https://github.com/<repoFullName>/`, else `null`. */
export function githubRepositoryUrl(rawUrl: string | null | undefined, repoFullName: string): string | null {
  if (!URL.canParse(rawUrl ?? "")) {
    return null;
  }
  const url = new URL(rawUrl ?? "");
  const [owner, repository, page] = url.pathname.split("/").filter((segment) => segment !== "");
  const allowed =
    url.protocol === "https:" &&
    url.hostname.toLowerCase() === "github.com" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    `${owner}/${repository}`.toLowerCase() === repoFullName.toLowerCase() &&
    page !== undefined &&
    githubUrlSchema.safeParse(url.href).success;
  return allowed ? url.href : null;
}
