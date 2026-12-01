import { and, eq } from "drizzle-orm";
import { assertAuthorized, type AuthUser } from "@voiceai/auth";
import { writeAudit } from "./audit";
import { MessagingError } from "./messaging";
import { withOrg, type Db } from "./client";
import { campaigns, postCallSequenceRules, POST_CALL_RULE_STATUSES, sequences } from "./schema";

export type PostCallRuleStatus = (typeof POST_CALL_RULE_STATUSES)[number];
export { POST_CALL_RULE_STATUSES };

/** The organisation's "after a call" rules: for each lead status, the sequence to start. */
export async function listPostCallRules(db: Db, actor: AuthUser) {
  assertAuthorized(actor, "calls.place");
  return withOrg(db, actor.orgId, (tx) => tx.select({ status: postCallSequenceRules.status, sequenceId: postCallSequenceRules.sequenceId, recallCampaignId: postCallSequenceRules.recallCampaignId, recallAfterMin: postCallSequenceRules.recallAfterMin })
    .from(postCallSequenceRules));
}

export interface PostCallRuleInput { sequenceId?: string | null; recallCampaignId?: string | null; recallAfterMin?: number | null }

/** Sets (or replaces) what happens for a status: a sequence to start, a call again after a wait, or both. Nothing set removes the rule. */
export async function savePostCallRule(db: Db, actor: AuthUser, status: PostCallRuleStatus, input: PostCallRuleInput) {
  assertAuthorized(actor, "calls.place");
  if (!POST_CALL_RULE_STATUSES.includes(status)) throw new MessagingError("that status cannot start a follow-up");
  const sequenceId = input.sequenceId || null;
  const recallCampaignId = input.recallCampaignId || null;
  const recallAfterMin = recallCampaignId ? input.recallAfterMin ?? null : null;
  if (!sequenceId && !recallCampaignId) return deletePostCallRule(db, actor, status);
  if (recallCampaignId && (!Number.isInteger(recallAfterMin) || recallAfterMin! < 5 || recallAfterMin! > 43200)) throw new MessagingError("the wait before calling again must be 5 minutes to 30 days");
  return withOrg(db, actor.orgId, async (tx) => {
    if (sequenceId) {
      const [q] = await tx.select({ id: sequences.id }).from(sequences).where(and(eq(sequences.id, sequenceId), eq(sequences.status, "active")));
      if (!q) throw new MessagingError("active sequence not found");
    }
    if (recallCampaignId) {
      const [c] = await tx.select({ id: campaigns.id, status: campaigns.status }).from(campaigns).where(eq(campaigns.id, recallCampaignId));
      if (!c || !["scheduled", "running", "paused"].includes(c.status)) throw new MessagingError("pick a campaign that is scheduled, running or paused");
    }
    await tx.insert(postCallSequenceRules).values({ orgId: actor.orgId, status, sequenceId, recallCampaignId, recallAfterMin })
      .onConflictDoUpdate({ target: [postCallSequenceRules.orgId, postCallSequenceRules.status], set: { sequenceId, recallCampaignId, recallAfterMin } });
    await writeAudit(tx, { orgId: actor.orgId, actorUserId: actor.id, action: "post_call_rule.save", entity: "post_call_sequence_rules", entityId: actor.orgId, after: { status, sequenceId, recallCampaignId, recallAfterMin } });
    return { status, sequenceId, recallCampaignId, recallAfterMin };
  });
}

/** Removes the rule for a status (nothing starts automatically for it any more). */
export async function deletePostCallRule(db: Db, actor: AuthUser, status: PostCallRuleStatus) {
  assertAuthorized(actor, "calls.place");
  return withOrg(db, actor.orgId, async (tx) => {
    await tx.delete(postCallSequenceRules).where(and(eq(postCallSequenceRules.orgId, actor.orgId), eq(postCallSequenceRules.status, status)));
    await writeAudit(tx, { orgId: actor.orgId, actorUserId: actor.id, action: "post_call_rule.delete", entity: "post_call_sequence_rules", entityId: actor.orgId, after: { status } });
    return { status };
  });
}
