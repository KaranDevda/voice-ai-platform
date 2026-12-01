-- A rule may now also call the lead again: after N minutes, in a chosen campaign. A rule needs a sequence, a re-call, or both.
ALTER TABLE post_call_sequence_rules ALTER COLUMN sequence_id DROP NOT NULL;--> statement-breakpoint
ALTER TABLE post_call_sequence_rules ADD COLUMN IF NOT EXISTS recall_campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE post_call_sequence_rules ADD COLUMN IF NOT EXISTS recall_after_min integer;--> statement-breakpoint
ALTER TABLE post_call_sequence_rules DROP CONSTRAINT IF EXISTS post_call_sequence_rules_recall_chk;--> statement-breakpoint
ALTER TABLE post_call_sequence_rules ADD CONSTRAINT post_call_sequence_rules_recall_chk CHECK (
  (sequence_id IS NOT NULL OR (recall_campaign_id IS NOT NULL AND recall_after_min IS NOT NULL))
  AND (recall_campaign_id IS NULL) = (recall_after_min IS NULL)
  AND (recall_after_min IS NULL OR recall_after_min BETWEEN 5 AND 43200)
);
