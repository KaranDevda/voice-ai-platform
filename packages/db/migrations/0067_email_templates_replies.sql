-- E-mail templates (a subject line plus the text) and tracked replies.
-- Templates and messages and sequence steps get a subject. Replies come in through an inbound webhook: worker_email_inbound files the reply under the lead,
-- found by the Message-ID of the e-mail it answers (In-Reply-To) or, failing that, by the sender's address when exactly one lead in the platform has it.
ALTER TABLE "sms_templates" ADD COLUMN "channel" text DEFAULT 'sms' NOT NULL;--> statement-breakpoint
ALTER TABLE "sms_templates" ADD COLUMN "subject" text;--> statement-breakpoint
ALTER TABLE "sms_templates" ADD CONSTRAINT "sms_templates_channel_chk" CHECK ("channel" IN ('sms','email'));--> statement-breakpoint
ALTER TABLE "sms_messages" ADD COLUMN "subject" text;--> statement-breakpoint
ALTER TABLE "sequence_steps" ADD COLUMN "subject" text;--> statement-breakpoint
CREATE INDEX "sms_messages_email_ref_idx" ON "sms_messages" ("provider_uuid") WHERE "channel" = 'email';--> statement-breakpoint
CREATE OR REPLACE FUNCTION worker_sequence_tick(p_limit integer DEFAULT 50) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
BEGIN
  UPDATE sequence_enrollments e SET status = 'stopped' FROM leads l
   WHERE l.id = e.lead_id AND e.status IN ('active', 'paused') AND (l.dnd_flag OR l.consent_status IN ('denied', 'withdrawn'));
  WITH due AS (
    SELECT e.id, e.org_id, e.lead_id, e.next_step AS step_position, s.body, s.dlt_template_id, s.channel, s.wa_template, s.subject
      FROM sequence_enrollments e
      JOIN sequences q ON q.id = e.sequence_id AND q.status = 'active'
      JOIN sequence_steps s ON s.sequence_id = e.sequence_id AND s.position = e.next_step
     WHERE e.status = 'active' AND e.next_run_at <= now()
     ORDER BY e.next_run_at LIMIT greatest(1, least(p_limit, 200)) FOR UPDATE OF e SKIP LOCKED
  ), queued AS (
    INSERT INTO sms_messages (org_id, lead_id, direction, body, status, dlt_template_id, channel, wa_template, subject, enrollment_id, sequence_step_position)
    SELECT d.org_id, d.lead_id, 'outbound', d.body, 'queued', d.dlt_template_id, d.channel, d.wa_template, d.subject, d.id, d.step_position FROM due d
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
RETURNS TABLE (id uuid, org_id uuid, phone text, body text, dlt_template_id text, person_name text, person_fields jsonb, channel text, wa_template text, email text, subject text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
BEGIN
  UPDATE sms_messages m SET status = 'failed', error = 'Do Not Disturb or no consent'
    FROM leads l WHERE l.id = m.lead_id AND m.direction = 'outbound' AND m.status = 'queued' AND (l.dnd_flag OR l.consent_status IN ('denied', 'withdrawn'));
  UPDATE sms_messages m SET status = 'failed', error = 'The lead has no e-mail address'
    FROM leads l WHERE l.id = m.lead_id AND m.direction = 'outbound' AND m.status = 'queued' AND m.channel = 'email' AND coalesce(btrim(l.email), '') = '';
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
    RETURNING m.id, m.org_id, m.lead_id, m.body, m.dlt_template_id, m.channel, m.wa_template, m.subject
  )
  SELECT c.id, c.org_id, l.phone_e164, c.body, c.dlt_template_id, l.name, l.custom_fields, c.channel, c.wa_template, l.email, c.subject FROM claimed c JOIN leads l ON l.id = c.lead_id;
END $$;--> statement-breakpoint
-- A reply to an e-mail we sent. Returns the lead it was filed under, or null when nobody matches (the sender is then not stored anywhere).
-- STOP / UNSUBSCRIBE in the text switches Do Not Disturb on and ends the lead's sequences, like a text does.
CREATE FUNCTION worker_email_inbound(p_in_reply_to text, p_from text, p_subject text, p_body text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_org uuid; v_lead uuid; v_ref text := nullif(btrim(coalesce(p_in_reply_to, ''), ' <>'), ''); v_from text := lower(btrim(coalesce(p_from, ''))); v_n integer; v_text text;
BEGIN
  IF v_ref IS NOT NULL THEN
    SELECT m.org_id, m.lead_id INTO v_org, v_lead FROM sms_messages m
     WHERE m.channel = 'email' AND m.direction = 'outbound' AND m.provider_uuid = v_ref AND m.lead_id IS NOT NULL ORDER BY m.created_at DESC LIMIT 1;
  END IF;
  IF v_lead IS NULL AND v_from <> '' THEN
    SELECT count(*) INTO v_n FROM leads WHERE lower(btrim(email)) = v_from;
    IF v_n = 1 THEN SELECT org_id, id INTO v_org, v_lead FROM leads WHERE lower(btrim(email)) = v_from; END IF;
  END IF;
  IF v_lead IS NULL THEN RETURN NULL; END IF;
  v_text := left(CASE WHEN coalesce(btrim(p_subject), '') = '' THEN '' ELSE 'Subject: ' || btrim(p_subject) || E'\n\n' END || coalesce(p_body, ''), 1600);
  INSERT INTO sms_messages (org_id, lead_id, direction, body, status, channel, subject) VALUES (v_org, v_lead, 'inbound', v_text, 'received', 'email', left(p_subject, 300));
  IF lower(btrim(split_part(coalesce(p_body, ''), E'\n', 1))) IN ('stop', 'unsubscribe', 'cancel', 'end', 'quit') THEN
    UPDATE leads SET dnd_flag = true WHERE id = v_lead;
    UPDATE sequence_enrollments SET status = 'stopped' WHERE lead_id = v_lead AND status IN ('active', 'paused');
  END IF;
  RETURN v_lead;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'voiceai_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION worker_sms_claim(integer), worker_email_inbound(text, text, text, text) TO voiceai_app';
  END IF;
END $$;
