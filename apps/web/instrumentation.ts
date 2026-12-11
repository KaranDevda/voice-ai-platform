/**
 * Runs once when the server starts: loads the provider keys staff saved in the website (Platform > Provider keys) into this
 * process's environment, and refreshes them every minute, so a key can be changed without editing the env file.
 */
export async function register() {
  // The Node-only part lives in its own file so the edge build of this file never sees the database driver.
  if (process.env.NEXT_RUNTIME === "nodejs") await (await import("./instrumentation-node")).registerNode();
}

/** Next calls this for every unhandled error on the server (API routes and pages). It is recorded in the Error log for the signed-in person's organisation. */
export async function onRequestError(
  err: unknown,
  request: { path: string; method: string; headers: Record<string, string | string[] | undefined> },
) {
  if (process.env.NEXT_RUNTIME === "nodejs") await (await import("./instrumentation-node")).recordNodeError(err, request);
}
