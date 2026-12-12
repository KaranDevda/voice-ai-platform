import { removeCalendarConnection } from "@voiceai/db";
import { revokeGoogleToken } from "@voiceai/providers";
import { toResponse } from "@/lib/api-errors";
import { assertSameOrigin, getDb, requireUser } from "@/lib/server";

/** Disconnects Google Calendar and asks Google to revoke the token. Events already created stay in the calendar. */
export async function POST() {
  if (!(await assertSameOrigin())) return Response.json({ error: "bad_origin" }, { status: 403 });
  const user = await requireUser();
  if (user instanceof Response) return user;
  try {
    const { refreshToken } = await removeCalendarConnection(getDb(), user);
    if (refreshToken) await revokeGoogleToken({}, refreshToken).catch(() => undefined);
    return Response.json({ ok: true });
  } catch (err) {
    return toResponse(err);
  }
}
