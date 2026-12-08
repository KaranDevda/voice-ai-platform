-- SIP address monitors: a record with no carrier account behind it, only a SIP address that is tested for reachability every few minutes.
-- They live in sip_trunks with carrier 'generic' (provider_trunk_sid is then 'monitor:<uuid>'). The worker takes Twilio trunks only when Twilio is set up.
ALTER TABLE "sip_trunks" DROP CONSTRAINT "sip_trunks_carrier_chk";--> statement-breakpoint
ALTER TABLE "sip_trunks" ADD CONSTRAINT "sip_trunks_carrier_chk" CHECK ("carrier" IN ('twilio','generic'));--> statement-breakpoint
DROP FUNCTION worker_trunks_due(integer, integer);--> statement-breakpoint
CREATE FUNCTION worker_trunks_due(p_stale_minutes integer DEFAULT 5, p_limit integer DEFAULT 20, p_twilio boolean DEFAULT true)
RETURNS TABLE (id uuid, org_id uuid, org_name text, name text, provider_trunk_sid text, carrier text, origination_urls text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.org_id, o.name, t.name, t.provider_trunk_sid, t.carrier, t.origination_urls
    FROM sip_trunks t JOIN organizations o ON o.id = t.org_id
   WHERE (t.carrier = 'generic' OR (t.carrier = 'twilio' AND p_twilio))
     AND (t.last_checked_at IS NULL OR t.last_checked_at < now() - make_interval(mins => greatest(1, p_stale_minutes)))
   ORDER BY t.last_checked_at NULLS FIRST
   LIMIT greatest(1, least(p_limit, 100))
$$;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'voiceai_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION worker_trunks_due(integer, integer, boolean) TO voiceai_app';
  END IF;
END $$;
