import { assertTrunkRoom, checkSipUrl, checkTrunkName, recordSipMonitor } from "@voiceai/db";
import { z } from "zod";
import { toResponse } from "@/lib/api-errors";
import { assertSameOrigin, getDb, requireUser } from "@/lib/server";

/** Adds a SIP address to watch. No carrier account is needed: the worker tests that the address answers, every few minutes, and tells the admins if it stops. */
export async function POST(req: Request) {
  if (!(await assertSameOrigin())) return Response.json({ error: "bad_origin" }, { status: 403 });
  const user = await requireUser();
  if (user instanceof Response) return user;
  const parsed = z.object({ name: z.string().max(80), sipUrl: z.string().max(255) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
  try {
    const name = checkTrunkName(parsed.data.name), sipUrl = checkSipUrl(parsed.data.sipUrl);
    await assertTrunkRoom(getDb(), user);
    return Response.json(await recordSipMonitor(getDb(), user, { name, sipUrl }), { status: 201 });
  } catch (err) { return toResponse(err); }
}
