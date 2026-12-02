import { z } from "zod";
import { deleteAvatar, getAvatarImage } from "@voiceai/db";
import { toResponse } from "@/lib/api-errors";
import { assertSameOrigin, getDb, requireUser } from "@/lib/server";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) return Response.json({ error: "invalid_request" }, { status: 400 });
  try {
    const { image, mime } = await getAvatarImage(getDb(), user, id.data);
    return new Response(new Uint8Array(image), { headers: { "content-type": mime, "cache-control": "private, max-age=300" } });
  } catch (err) { return toResponse(err); }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await assertSameOrigin())) return Response.json({ error: "bad_origin" }, { status: 403 });
  const user = await requireUser();
  if (user instanceof Response) return user;
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) return Response.json({ error: "invalid_request" }, { status: 400 });
  try { return Response.json(await deleteAvatar(getDb(), user, id.data)); } catch (err) { return toResponse(err); }
}
