export async function registerNode() {
  try {
    const [{ startPlatformSecrets }, { getDb }] = await Promise.all([import("@voiceai/db"), import("./lib/server")]);
    startPlatformSecrets(getDb(), { log: (l) => console.log(l) });
  } catch (e) {
    console.warn("provider keys from the website could not be loaded:", e instanceof Error ? e.message : e);
  }
}

export async function recordNodeError(err: unknown, request: { path: string; method: string; headers: Record<string, string | string[] | undefined> }) {
  try {
    const { recordServerError } = await import("./lib/record-error");
    await recordServerError(err, request);
  } catch {
    // Logging must never make a failing request worse.
  }
}
