/** The hand-written service worker in `public/` (TASK-043). */
export const SERVICE_WORKER_PATH = "/sw.js";

const ENTRY_CHUNK_NAME = /\/([A-Za-z0-9_-]{1,64})\.js$/;

/**
 * `/sw.js?build=<id>`, where `<id>` is the content-hashed name of the chunk
 * this module is bundled into (`index-<hash>`). A new build changes the
 * registration URL, so the browser installs the new worker, which names its
 * caches after the id and deletes the previous build's caches on activation.
 * A module URL without such a name registers the unversioned worker.
 */
export function serviceWorkerUrl(moduleUrl: string): string {
  const build = ENTRY_CHUNK_NAME.exec(new URL(moduleUrl).pathname)?.[1];
  return build ? `${SERVICE_WORKER_PATH}?build=${build}` : SERVICE_WORKER_PATH;
}

/**
 * Registers the service worker after the page has loaded, so it never
 * competes with the first render. Called from `main.tsx` in production
 * builds only; a browser without service workers keeps working online.
 */
export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  const register = () => {
    navigator.serviceWorker
      .register(serviceWorkerUrl(import.meta.url), { scope: "/", updateViaCache: "none" })
      .catch((error: unknown) => {
        console.warn("DotTeam service worker registration failed", error);
      });
  };
  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register, { once: true });
  }
}
