import { z } from "zod";
import { createRecording, listRecordings, RECORDING_MAX_BYTES } from "@voiceai/db";
import { toResponse } from "@/lib/api-errors";
import { assertSameOrigin, getDb, requireUser } from "@/lib/server";

const fields = z.object({
  label: z.string().trim().min(1).max(80),
  script: z.string().max(1000).optional(),
  durationMs: z.coerce.number().int().min(0).max(10 * 60_000).default(0),
});

export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  try { return Response.json(await listRecordings(getDb(), user)); } catch (err) { return toResponse(err); }
}

export async function POST(req: Request) {
  if (!(await assertSameOrigin())) return Response.json({ error: "bad_origin" }, { status: 403 });
  const user = await requireUser();
  if (user instanceof Response) return user;
  const form = await req.formData().catch(() => null);
  const file = form?.get("video");
  if (!form || !(file instanceof File)) return Response.json({ error: "invalid_request" }, { status: 400 });
  if (file.size > RECORDING_MAX_BYTES) return Response.json({ error: "avatar", message: "the recording is too large (20 MB at most)" }, { status: 413 });
  const parsed = fields.safeParse({ label: form.get("label"), script: form.get("script") ?? undefined, durationMs: form.get("durationMs") ?? 0 });
  if (!parsed.success) return Response.json({ error: "invalid_request", issues: parsed.error.issues }, { status: 400 });
  try {
    const mime = (file.type || "video/webm").split(";")[0]!;
    return Response.json(await createRecording(getDb(), user, { ...parsed.data, mime, video: Buffer.from(await file.arrayBuffer()) }), { status: 201 });
  } catch (err) { return toResponse(err); }
}
