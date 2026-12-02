-- Saved talking avatars: made once from a short video or photo of a consenting person, reused on Live and in calls.
CREATE TABLE IF NOT EXISTS avatars (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  source text NOT NULL DEFAULT 'photo',
  image bytea NOT NULL,
  mime text NOT NULL DEFAULT 'image/jpeg',
  width integer NOT NULL,
  height integer NOT NULL,
  quality real NOT NULL DEFAULT 0,
  mouth jsonb,
  voice_profile_id uuid REFERENCES voice_profiles(id) ON DELETE SET NULL,
  consent_by_user_id uuid NOT NULL REFERENCES users(id),
  consent_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT avatars_source_chk CHECK (source IN ('video','photo'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS avatars_org_name_uq ON avatars (org_id, lower(name));--> statement-breakpoint
ALTER TABLE avatars ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY org_isolation ON avatars AS PERMISSIVE FOR ALL TO public USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY platform_all ON avatars AS PERMISSIVE FOR ALL TO public USING (current_setting('app.platform', true) = 'on') WITH CHECK (current_setting('app.platform', true) = 'on');--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'voiceai_app') THEN
    EXECUTE 'GRANT ALL ON TABLE avatars TO voiceai_app';
  END IF;
END $$;
