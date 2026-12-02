-- Webcam recordings kept in the Avatars section: the video, the script that was read, and its length.
CREATE TABLE IF NOT EXISTS avatar_recordings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  label text NOT NULL,
  mime text NOT NULL DEFAULT 'video/webm',
  video bytea NOT NULL,
  size_bytes integer NOT NULL,
  duration_ms integer NOT NULL DEFAULT 0,
  script text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS avatar_recordings_org_idx ON avatar_recordings (org_id, created_at);--> statement-breakpoint
ALTER TABLE avatar_recordings ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY org_isolation ON avatar_recordings AS PERMISSIVE FOR ALL TO public USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY platform_all ON avatar_recordings AS PERMISSIVE FOR ALL TO public USING (current_setting('app.platform', true) = 'on') WITH CHECK (current_setting('app.platform', true) = 'on');--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'voiceai_app') THEN
    EXECUTE 'GRANT ALL ON TABLE avatar_recordings TO voiceai_app';
  END IF;
END $$;
