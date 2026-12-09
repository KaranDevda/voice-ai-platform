-- 0039 created the column as "at"; the schema and queries use created_at.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='cron_jobs' AND column_name='at')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='cron_jobs' AND column_name='created_at') THEN
    ALTER TABLE cron_jobs RENAME COLUMN "at" TO created_at;
  END IF;
END $$;
