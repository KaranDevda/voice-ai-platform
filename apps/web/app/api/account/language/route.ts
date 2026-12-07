import { z } from "zod";
import { isLanguageCode, setUserLanguage } from "@voiceai/db";
import { toResponse } from "@/lib/api-errors";
import { assertSameOrigin, getDb, requireUser } from "@/lib/server";

/** A signed-in person saves their interface language, so it follows them to other browsers and devices. */
export async function POST(req: Request) {
  if (!(await assertSameOrigin())) return Response.json({ error: "bad_origin" }, { status: 403 });
  const user = await requireUser();
  if (user instanceof Response) return user;
  const b = z.object({ language: z.string().refine(isLanguageCode) }).safeParse(await req.json().catch(() => null));
  if (!b.success) return Response.json({ error: "invalid_request" }, { status: 400 });
  try {
    await setUserLanguage(getDb(), user.orgId, user.id, b.data.language);
    return Response.json({ ok: true });
  } catch (err) { return toResponse(err); }
}
