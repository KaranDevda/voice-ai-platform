import { z } from "zod";
import { listPostCallRules, POST_CALL_RULE_STATUSES, savePostCallRule } from "@voiceai/db";
import { toResponse } from "@/lib/api-errors";
import { assertSameOrigin, getDb, requireUser } from "@/lib/server";

const status = z.enum(POST_CALL_RULE_STATUSES);

export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  try { return Response.json(await listPostCallRules(getDb(), user)); } catch (err) { return toResponse(err); }
}

/** Sets the sequence to start for a status (replaces the old one), or the campaign to call the lead again in and how many minutes to wait; nothing set removes the rule. */
export async function PUT(req: Request) {
  if (!(await assertSameOrigin())) return Response.json({ error: "bad_origin" }, { status: 403 });
  const user = await requireUser();
  if (user instanceof Response) return user;
  const parsed = z.object({ status, sequenceId: z.string().uuid().nullable().optional(), recallCampaignId: z.string().uuid().nullable().optional(), recallAfterMin: z.number().int().min(5).max(43200).nullable().optional() }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
  try {
    const { status: s, ...rest } = parsed.data;
    return Response.json(await savePostCallRule(getDb(), user, s, rest));
  } catch (err) { return toResponse(err); }
}
