-- After a call ends and the AI has analysed it, a lead whose status is X is enrolled automatically in the sequence chosen for X.
CREATE TABLE IF NOT EXISTS post_call_sequence_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  status text NOT NULL,
  sequence_id uuid NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT post_call_sequence_rules_status_chk CHECK (status IN ('contacted','interested','callback_requested','not_interested'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS post_call_sequence_rules_uq ON post_call_sequence_rules (org_id, status);--> statement-breakpoint
ALTER TABLE post_call_sequence_rules ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY org_isolation ON post_call_sequence_rules AS PERMISSIVE FOR ALL TO public USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'voiceai_app') THEN
    EXECUTE 'GRANT ALL ON TABLE post_call_sequence_rules TO voiceai_app';
  END IF;
END $$;
