export interface VersionManifest {
  version: string;
  builtAt?: string;
}

export const VERSION_POLL_INTERVAL_MS = 60_000;
const FOCUS_THROTTLE_MS = 30_000;

export async function checkForUpdate(
  currentVersion: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  try {
    const res = await fetchImpl(`/version.json?t=${Date.now()}`, {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<VersionManifest>;
    if (typeof data.version === "string" && data.version.length > 0 && data.version !== currentVersion) {
      return data.version;
    }
    return null;
  } catch {
    return null;
  }
}

export function startVersionWatcher(
  currentVersion: string,
  onUpdate: (newVersion: string) => void,
  fetchImpl: typeof fetch = fetch,
): () => void {
  let stopped = false;
  let lastCheckAt = 0;

  const runCheck = async (force = false) => {
    if (stopped) return;
    const now = Date.now();
    if (!force && now - lastCheckAt < FOCUS_THROTTLE_MS) return;
    lastCheckAt = now;
    const next = await checkForUpdate(currentVersion, fetchImpl);
    if (!stopped && next) {
      onUpdate(next);
    }
  };

  const intervalId = window.setInterval(() => {
    void runCheck(true);
  }, VERSION_POLL_INTERVAL_MS);

  const onVisibility = () => {
    if (document.visibilityState === "visible") {
      void runCheck(false);
    }
  };

  const onFocus = () => {
    void runCheck(false);
  };

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("focus", onFocus);

  return () => {
    stopped = true;
    window.clearInterval(intervalId);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("focus", onFocus);
  };
}
