import { saveCalendarConnection } from "@voiceai/db";
import { exchangeGoogleCode } from "@voiceai/providers";
import { googleClient } from "@/lib/google";
import { getDb, requireUser } from "@/lib/server";
import { verifyToken } from "@/lib/session";

/** Google sends the admin back here with a one-time code. The state must be ours, unexpired, and belong to the signed-in admin. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const back = (q: string) => Response.redirect(new URL(`/settings?calendar=${q}`, req.url), 302);
  const user = await requireUser();
  if (user instanceof Response) return Response.redirect(new URL("/login", req.url), 302);
  if (url.searchParams.get("error")) return back("denied");
  const claims = await verifyToken(url.searchParams.get("state") ?? undefined, "calendar");
  if (!claims || claims.sub !== user.id || claims.org !== user.orgId) return back("bad_state");
  const code = url.searchParams.get("code");
  const client = googleClient(req);
  if (!code || !client) return back("not_configured");
  try {
    const t = await exchangeGoogleCode(client, code);
    await saveCalendarConnection(getDb(), user, t);
    return back("connected");
  } catch (err) {
    console.warn("google calendar connect failed:", err instanceof Error ? err.message : err);
    return back("failed");
  }
}
