import { sql } from "drizzle-orm";
import { createDb } from "./client";
import { saveAnalysis } from "./post-call";

/**
 * DEV ONLY. Pretends the AI has just analysed a finished call, so you can watch the "after a call" rules (text sequence, call again)
 * work without speaking on a call. It runs the same saveAnalysis the worker runs.
 *
 *   pnpm --filter @voiceai/db demo:post-call --list
 *   pnpm --filter @voiceai/db demo:post-call --status interested
 *   pnpm --filter @voiceai/db demo:post-call --lead 98765 --status callback_requested --confidence 0.9
 *   pnpm --filter @voiceai/db demo:post-call --status not_interested --dnd
 *
 * Picks a call that has no AI insights yet (the newest, or the newest of the lead whose name or phone contains --lead). A call can be
 * "analysed" once, so use another call (or lead) for the next try. Connects as the database owner on this Mac (DEMO_DB_URL to change).
 */
const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const STATUSES = ["interested", "callback_requested", "contacted", "not_interested", "new"] as const;
const status = (flag("status") ?? "interested") as (typeof STATUSES)[number];
const confidence = Number(flag("confidence") ?? 0.95);
const leadFilter = flag("lead");
if (!STATUSES.includes(status)) { console.error(`--status must be one of: ${STATUSES.join(", ")}`); process.exit(1); }

const url = process.env.DEMO_DB_URL ?? `postgres://${process.env.USER}@localhost:5432/voiceai_dev`;
const { db, pool } = createDb(url);
try {
  const like = leadFilter ? `%${leadFilter}%` : "%";
  const rows = (await db.execute<{ call_id: string; org_id: string; lead: string | null; phone: string; lead_status: string; started: string }>(sql`
    select c.id as call_id, c.org_id, l.name as lead, l.phone_e164 as phone, l.status as lead_status, c.started_at as started
    from call_logs c join leads l on l.id = c.lead_id
    left join call_insights i on i.call_log_id = c.id
    where i.call_log_id is null and (l.name ilike ${like} or l.phone_e164 like ${like})
    order by c.started_at desc limit 10`)).rows;
  if (args.includes("--list")) {
    console.table(rows.map((r) => ({ lead: r.lead, phone: r.phone, status: r.lead_status, call: r.call_id.slice(0, 8), started: r.started })));
    process.exit(0);
  }
  const call = rows[0];
  if (!call) { console.error("No call without insights found" + (leadFilter ? ` for "${leadFilter}"` : "") + ". Make a call in Live conversation or the Web dialer first, or try a different lead."); process.exit(1); }
  const result = await saveAnalysis(db, { callLogId: call.call_id, orgId: call.org_id }, {
    summary: `Demo: the caller sounded ${status.replace("_", " ")}.`,
    sentimentScore: status === "not_interested" ? -0.4 : 0.7, sentimentLabel: status === "not_interested" ? "negative" : "positive",
    intent: `demo ${status}`, nextAction: "follow up", suggestedStatus: status, confidence, doNotCall: args.includes("--dnd"),
  } as never, "demo-script");
  console.log(`Lead: ${call.lead ?? call.phone}  (was "${call.lead_status}")`);
  console.log(`Marked: ${status} at ${Math.round(confidence * 100)}%  ->  status ${result.status}`);
  console.log(`Text sequence started: ${result.enrolled ? "yes" : "no"}`);
  console.log(`Call again booked: ${result.recallAt ? new Date(result.recallAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST" : "no"}`);
  if (result.dndSet) console.log("Do Not Disturb switched on.");
  console.log("Now open the lead, the sequence, the campaign and the audit log to see it.");
} finally { await pool.end(); }
