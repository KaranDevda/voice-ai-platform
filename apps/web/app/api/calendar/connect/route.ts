import { googleAuthUrl } from "@voiceai/providers";
import { googleClient } from "@/lib/google";
import { requireUser } from "@/lib/server";
import { CALENDAR_STATE_TTL_S, signToken } from "@/lib/session";

/** Starts "Connect Google Calendar": sends the admin to Google with a signed, 10-minute state naming them and their organisation. */
export async function GET(req: Request) {
  const user = await requireUser();
  if (user instanceof Response) return Response.redirect(new URL("/login", req.url), 302);
  const back = (q: string) => Response.redirect(new URL(`/settings?calendar=${q}`, req.url), 302);
  if (!user.permissions.includes("org_settings.write")) return back("forbidden");
  const client = googleClient(req);
  if (!client) return back("not_configured");
  const state = await signToken({ sub: user.id, org: user.orgId }, CALENDAR_STATE_TTL_S, "calendar");
  return Response.redirect(googleAuthUrl(client, state), 302);
}
