-- Google Calendar for AI bookings: one connection per organisation (tokens encrypted), and the event each booking became.
CREATE TABLE IF NOT EXISTS calendar_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL UNIQUE REFERENCES organizations(id),
  connected_by uuid REFERENCES users(id) ON DELETE SET NULL,
  provider text NOT NULL DEFAULT 'google',
  account_email text,
  credentials_enc text NOT NULL,
  status text NOT NULL DEFAULT 'ok',
  last_error text,
  last_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT calendar_connections_provider_chk CHECK (provider IN ('google')),
  CONSTRAINT calendar_connections_status_chk CHECK (status IN ('ok','needs_reconnect','error'))
);--> statement-breakpoint
ALTER TABLE calendar_connections ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY org_isolation ON calendar_connections AS PERMISSIVE FOR ALL TO public USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY platform_all ON calendar_connections AS PERMISSIVE FOR ALL TO public USING (current_setting('app.platform', true) = 'on') WITH CHECK (current_setting('app.platform', true) = 'on');--> statement-breakpoint
ALTER TABLE call_bookings ADD COLUMN IF NOT EXISTS calendar_event_id text;--> statement-breakpoint
ALTER TABLE call_bookings ADD COLUMN IF NOT EXISTS calendar_link text;--> statement-breakpoint
ALTER TABLE call_bookings ADD COLUMN IF NOT EXISTS calendar_status text NOT NULL DEFAULT 'none';--> statement-breakpoint
ALTER TABLE call_bookings ADD COLUMN IF NOT EXISTS calendar_error text;--> statement-breakpoint
ALTER TABLE call_bookings ADD COLUMN IF NOT EXISTS reminder_sent_at timestamptz;--> statement-breakpoint
ALTER TABLE call_bookings ADD CONSTRAINT call_bookings_calendar_status_chk CHECK (calendar_status IN ('none','created','failed','cancelled'));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS call_bookings_reminder_idx ON call_bookings (scheduled_for) WHERE reminder_sent_at IS NULL AND status IN ('requested','confirmed');--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'voiceai_app') THEN
    EXECUTE 'GRANT ALL ON TABLE calendar_connections TO voiceai_app';
  END IF;
END $$;
--> statement-breakpoint
-- The reminder worker has no organisation context, so it asks through this function (run by ONE worker). A booking is due when its organisation
-- turned reminders on, it is still wanted, it has a lead with a phone that is not Do Not Disturb, and it starts within the reminder window.
CREATE OR REPLACE FUNCTION worker_booking_reminders_due(p_limit integer DEFAULT 20)
RETURNS TABLE (id uuid, org_id uuid, lead_id uuid, caller_name text, scheduled_for timestamptz, language text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT b.id, b.org_id, b.lead_id, b.caller_name, b.scheduled_for, b.language
    FROM call_bookings b
    JOIN organizations o ON o.id = b.org_id
    JOIN leads l ON l.id = b.lead_id
   WHERE b.reminder_sent_at IS NULL
     AND b.status IN ('requested', 'confirmed')
     AND b.scheduled_for > now()
     AND (o.settings_json->'calendar'->>'reminder') = 'true'
     AND b.scheduled_for <= now() + make_interval(mins => coalesce((o.settings_json->'calendar'->>'reminderMinutes')::int, 60))
     AND l.dnd_flag = false
   ORDER BY b.scheduled_for
   LIMIT greatest(1, least(p_limit, 100))
$$;
