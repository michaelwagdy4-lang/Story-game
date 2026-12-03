import { lazy, type ComponentType } from "react";

/**
 * After a deploy, a tab opened on the previous build still asks for the old,
 * hashed chunk files, which no longer exist ("Failed to fetch dynamically
 * imported module"). Reloading once fetches the new build. A short-lived
 * marker in sessionStorage stops a reload loop when the chunk is really
 * missing: the second failure is shown by the error boundary instead.
 */
const RELOAD_MARKER = "eliora:chunk-reload-at";
const RELOAD_WINDOW_MS = 30_000;

const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|ChunkLoadError|Loading chunk [\w-]+ failed/i;

export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? "");
  return CHUNK_ERROR.test(message);
}

type ReloadEnv = {
  storage: Pick<Storage, "getItem" | "setItem"> | null;
  reload: () => void;
  now: () => number;
};

function browserEnv(): ReloadEnv {
  let storage: ReloadEnv["storage"] = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  return { storage, reload: () => window.location.reload(), now: () => Date.now() };
}

/** Reloads the page once per window; returns whether a reload was started. */
export function reloadOnceForStaleChunk(env: ReloadEnv = browserEnv()): boolean {
  const { storage } = env;
  if (!storage) return false;
  try {
    const last = Number(storage.getItem(RELOAD_MARKER) ?? 0);
    if (last && env.now() - last < RELOAD_WINDOW_MS) return false;
    storage.setItem(RELOAD_MARKER, String(env.now()));
  } catch {
    return false;
  }
  env.reload();
  return true;
}

/** React.lazy that recovers from a stale deploy by reloading once. */
export function lazyWithReload<T extends ComponentType<any>>(factory: () => Promise<{ default: T }>) {
  return lazy(() =>
    factory().catch(error => {
      if (isChunkLoadError(error) && reloadOnceForStaleChunk()) {
        // The page is reloading; keep the Suspense fallback on screen.
        return new Promise<{ default: T }>(() => {});
      }
      throw error;
    })
  );
}

/** Vite reports a failed preload of a lazy chunk's dependencies here. */
export function installStaleChunkRecovery() {
  if (typeof window === "undefined") return;
  window.addEventListener("vite:preloadError", event => {
    if (reloadOnceForStaleChunk()) event.preventDefault();
  });
}
