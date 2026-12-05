-- WhatsApp as a second channel next to SMS. A message (and a sequence step) is "sms" or "whatsapp"; for WhatsApp, wa_template is the name of the
-- template approved in Meta (needed to start a conversation; without it the text is sent as a free message, which only works in the 24 h after the person wrote).
ALTER TABLE "sms_messages" ADD COLUMN "channel" text DEFAULT 'sms' NOT NULL;--> statement-breakpoint
ALTER TABLE "sms_messages" ADD COLUMN "wa_template" text;--> statement-breakpoint
ALTER TABLE "sms_messages" ADD CONSTRAINT "sms_messages_channel_chk" CHECK ("channel" IN ('sms','whatsapp'));--> statement-breakpoint
ALTER TABLE "sequence_steps" ADD COLUMN "channel" text DEFAULT 'sms' NOT NULL;--> statement-breakpoint
ALTER TABLE "sequence_steps" ADD COLUMN "wa_template" text;--> statement-breakpoint
ALTER TABLE "sequence_steps" ADD CONSTRAINT "sequence_steps_channel_chk" CHECK ("channel" IN ('sms','whatsapp'));--> statement-breakpoint
CREATE OR REPLACE FUNCTION worker_sequence_tick(p_limit integer DEFAULT 50) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
BEGIN
  UPDATE sequence_enrollments e SET status = 'stopped' FROM leads l
   WHERE l.id = e.lead_id AND e.status IN ('active', 'paused') AND (l.dnd_flag OR l.consent_status IN ('denied', 'withdrawn'));
  WITH due AS (
    SELECT e.id, e.org_id, e.lead_id, e.next_step AS step_position, s.body, s.dlt_template_id, s.channel, s.wa_template
      FROM sequence_enrollments e
      JOIN sequences q ON q.id = e.sequence_id AND q.status = 'active'
      JOIN sequence_steps s ON s.sequence_id = e.sequence_id AND s.position = e.next_step
     WHERE e.status = 'active' AND e.next_run_at <= now()
     ORDER BY e.next_run_at LIMIT greatest(1, least(p_limit, 200)) FOR UPDATE OF e SKIP LOCKED
  ), queued AS (
    INSERT INTO sms_messages (org_id, lead_id, direction, body, status, dlt_template_id, channel, wa_template, enrollment_id, sequence_step_position)
    SELECT d.org_id, d.lead_id, 'outbound', d.body, 'queued', d.dlt_template_id, d.channel, d.wa_template, d.id, d.step_position FROM due d
    RETURNING enrollment_id
  )
  UPDATE sequence_enrollments e SET
      next_step = e.next_step + 1,
      next_run_at = now() + make_interval(mins => coalesce((SELECT n.delay_min FROM sequence_steps n WHERE n.sequence_id = e.sequence_id AND n.position = e.next_step + 1), 0)),
      status = CASE WHEN EXISTS (SELECT 1 FROM sequence_steps n WHERE n.sequence_id = e.sequence_id AND n.position = e.next_step + 1) THEN 'active' ELSE 'completed' END
   WHERE e.id IN (SELECT id FROM due);
END $$;--> statement-breakpoint
DROP FUNCTION IF EXISTS worker_sms_claim(integer);--> statement-breakpoint
CREATE FUNCTION worker_sms_claim(p_limit integer DEFAULT 20)
RETURNS TABLE (id uuid, org_id uuid, phone text, body text, dlt_template_id text, person_name text, person_fields jsonb, channel text, wa_template text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
BEGIN
  UPDATE sms_messages m SET status = 'failed', error = 'Do Not Disturb or no consent'
    FROM leads l WHERE l.id = m.lead_id AND m.direction = 'outbound' AND m.status = 'queued' AND (l.dnd_flag OR l.consent_status IN ('denied', 'withdrawn'));
  RETURN QUERY
  WITH due AS (
    SELECT m.id FROM sms_messages m
      JOIN organizations o ON o.id = m.org_id
     WHERE m.direction = 'outbound' AND m.status = 'queued' AND m.lead_id IS NOT NULL
       AND (now() AT TIME ZONE 'Asia/Kolkata')::time >= coalesce(o.settings_json->'calling'->>'windowStart', '09:00')::time
       AND (now() AT TIME ZONE 'Asia/Kolkata')::time <  coalesce(o.settings_json->'calling'->>'windowEnd', '21:00')::time
     ORDER BY m.created_at LIMIT greatest(1, least(p_limit, 50)) FOR UPDATE OF m SKIP LOCKED
  ), claimed AS (
    UPDATE sms_messages m SET status = 'sending' WHERE m.id IN (SELECT d.id FROM due d)
    RETURNING m.id, m.org_id, m.lead_id, m.body, m.dlt_template_id, m.channel, m.wa_template
  )
  SELECT c.id, c.org_id, l.phone_e164, c.body, c.dlt_template_id, l.name, l.custom_fields, c.channel, c.wa_template FROM claimed c JOIN leads l ON l.id = c.lead_id;
END $$;
