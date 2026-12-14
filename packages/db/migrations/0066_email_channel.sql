-- E-mail as a third channel next to SMS and WhatsApp for follow-ups and sequence steps. The lead's e-mail is handed to the worker with the claimed
-- message; a lead without an e-mail address makes the message fail with a clear reason instead of being sent anywhere.
ALTER TABLE "sms_messages" DROP CONSTRAINT IF EXISTS "sms_messages_channel_chk";--> statement-breakpoint
ALTER TABLE "sms_messages" ADD CONSTRAINT "sms_messages_channel_chk" CHECK ("channel" IN ('sms','whatsapp','email'));--> statement-breakpoint
ALTER TABLE "sequence_steps" DROP CONSTRAINT IF EXISTS "sequence_steps_channel_chk";--> statement-breakpoint
ALTER TABLE "sequence_steps" ADD CONSTRAINT "sequence_steps_channel_chk" CHECK ("channel" IN ('sms','whatsapp','email'));--> statement-breakpoint
DROP FUNCTION IF EXISTS worker_sms_claim(integer);--> statement-breakpoint
CREATE FUNCTION worker_sms_claim(p_limit integer DEFAULT 20)
RETURNS TABLE (id uuid, org_id uuid, phone text, body text, dlt_template_id text, person_name text, person_fields jsonb, channel text, wa_template text, email text)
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
    RETURNING m.id, m.org_id, m.lead_id, m.body, m.dlt_template_id, m.channel, m.wa_template
  )
  SELECT c.id, c.org_id, l.phone_e164, c.body, c.dlt_template_id, l.name, l.custom_fields, c.channel, c.wa_template, l.email FROM claimed c JOIN leads l ON l.id = c.lead_id;
END $$;
