import { z } from "zod";
import { AVATAR_MAX_BYTES, createAvatar, listAvatars } from "@voiceai/db";
import { toResponse } from "@/lib/api-errors";
import { assertSameOrigin, getDb, requireUser } from "@/lib/server";

const mouth = z.object({ cx: z.number(), cy: z.number(), w: z.number(), chinY: z.number(), jawL: z.number(), jawR: z.number() });
const body = z.object({
  name: z.string().trim().min(1).max(80),
  source: z.enum(["video", "photo"]),
  /** JPEG of the chosen frame as a data URL (the browser picks and crops it; nothing else leaves the page). */
  image: z.string().regex(/^data:image\/(jpeg|png|webp);base64,/).max(Math.ceil(AVATAR_MAX_BYTES * 1.4)),
  width: z.number().int().min(64).max(4096),
  height: z.number().int().min(64).max(4096),
  quality: z.number().min(0).max(1),
  mouth: mouth.nullish(),
  voiceProfileId: z.string().uuid().nullish(),
  consentGiven: z.literal(true),
});

export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  try { return Response.json(await listAvatars(getDb(), user)); } catch (err) { return toResponse(err); }
}

export async function POST(req: Request) {
  if (!(await assertSameOrigin())) return Response.json({ error: "bad_origin" }, { status: 403 });
  const user = await requireUser();
  if (user instanceof Response) return user;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_request", issues: parsed.error.issues }, { status: 400 });
  const { image, ...rest } = parsed.data;
  const [head, b64] = image.split(",", 2) as [string, string];
  try {
    return Response.json(await createAvatar(getDb(), user, { ...rest, image: Buffer.from(b64, "base64"), mime: head.slice(5, head.indexOf(";")) }), { status: 201 });
  } catch (err) { return toResponse(err); }
}
