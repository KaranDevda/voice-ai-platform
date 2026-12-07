-- Scheduled SIP trunk monitoring. The worker checks every trunk on its own (worker_trunks_due), saves the result, and tells the organisation's admins
-- once when a trunk turns degraded or down and once when it is back to ok. alerted_status is the bad status already e-mailed about (null = nothing outstanding).
ALTER TABLE "sip_trunks" ADD COLUMN "alerted_status" text;--> statement-breakpoint
CREATE FUNCTION worker_trunks_due(p_stale_minutes integer DEFAULT 5, p_limit integer DEFAULT 20)
RETURNS TABLE (id uuid, org_id uuid, org_name text, name text, provider_trunk_sid text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.org_id, o.name, t.name, t.provider_trunk_sid
    FROM sip_trunks t JOIN organizations o ON o.id = t.org_id
   WHERE t.carrier = 'twilio' AND (t.last_checked_at IS NULL OR t.last_checked_at < now() - make_interval(mins => greatest(1, p_stale_minutes)))
   ORDER BY t.last_checked_at NULLS FIRST
   LIMIT greatest(1, least(p_limit, 100))
$$;--> statement-breakpoint
CREATE FUNCTION worker_trunk_health_save(p_id uuid, p_status text, p_checks jsonb, p_checked_at timestamptz)
RETURNS TABLE (notify text, emails text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t sip_trunks%ROWTYPE; v_notify text := '';
BEGIN
  IF p_status NOT IN ('ok', 'degraded', 'down') THEN RAISE EXCEPTION 'bad status'; END IF;
  SELECT * INTO t FROM sip_trunks WHERE sip_trunks.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE sip_trunks SET last_health_status = p_status, last_health_json = jsonb_build_object('checks', p_checks), last_checked_at = p_checked_at WHERE sip_trunks.id = p_id;
  IF p_status <> 'ok' AND t.alerted_status IS DISTINCT FROM p_status THEN v_notify := 'bad';
  ELSIF p_status = 'ok' AND t.alerted_status IS NOT NULL THEN v_notify := 'recovered'; END IF;
  RETURN QUERY SELECT v_notify,
    CASE WHEN v_notify = '' THEN '{}'::text[] ELSE coalesce((SELECT array_agg(DISTINCT u.email) FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE u.org_id = t.org_id AND u.status = 'active' AND r.key IN ('org_admin', 'super_admin')), '{}') END;
END $$;--> statement-breakpoint
CREATE FUNCTION worker_trunk_alert_done(p_id uuid, p_status text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE sip_trunks SET alerted_status = CASE WHEN p_status = 'ok' THEN NULL ELSE p_status END WHERE id = p_id
$$;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'voiceai_app') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION worker_trunks_due(integer, integer), worker_trunk_health_save(uuid, text, jsonb, timestamptz), worker_trunk_alert_done(uuid, text) TO voiceai_app';
  END IF;
END $$;
