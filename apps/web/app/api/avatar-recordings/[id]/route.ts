import { z } from "zod";
import { deleteRecording, getRecordingVideo } from "@voiceai/db";
import { toResponse } from "@/lib/api-errors";
import { assertSameOrigin, getDb, requireUser } from "@/lib/server";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) return Response.json({ error: "invalid_request" }, { status: 400 });
  try {
    const { video, mime } = await getRecordingVideo(getDb(), user, id.data);
    return new Response(new Uint8Array(video), { headers: { "content-type": mime, "content-length": String(video.length), "cache-control": "private, max-age=300" } });
  } catch (err) { return toResponse(err); }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await assertSameOrigin())) return Response.json({ error: "bad_origin" }, { status: 403 });
  const user = await requireUser();
  if (user instanceof Response) return user;
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) return Response.json({ error: "invalid_request" }, { status: 400 });
  try { return Response.json(await deleteRecording(getDb(), user, id.data)); } catch (err) { return toResponse(err); }
}
