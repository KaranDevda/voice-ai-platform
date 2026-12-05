-- Named CRMs (HubSpot, Salesforce, Zoho CRM, Dynamics 365): an endpoint can now be a CRM connection instead of a plain webhook.
-- credentials_enc holds the access/refresh tokens, encrypted by the app (AES-256-GCM); the sender also gets the lead's phone, name and e-mail.
ALTER TABLE "crm_endpoints" ADD COLUMN "provider" text DEFAULT 'webhook' NOT NULL;--> statement-breakpoint
ALTER TABLE "crm_endpoints" ADD COLUMN "credentials_enc" text;--> statement-breakpoint
ALTER TABLE "crm_endpoints" ADD CONSTRAINT "crm_endpoints_provider_chk" CHECK ("provider" IN ('webhook','hubspot','salesforce','zoho','dynamics'));--> statement-breakpoint
DROP FUNCTION IF EXISTS worker_crm_claim(integer);--> statement-breakpoint
CREATE FUNCTION worker_crm_claim(p_limit integer DEFAULT 20)
RETURNS TABLE (id uuid, event text, payload jsonb, url text, secret text, attempts integer, provider text, credentials_enc text, lead_name text, lead_phone text, lead_email text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
BEGIN
  UPDATE crm_deliveries d SET status = 'pending' WHERE d.status = 'sending' AND d.next_attempt_at <= now();
  RETURN QUERY
  WITH due AS (
    SELECT d.id FROM crm_deliveries d JOIN crm_endpoints e ON e.id = d.endpoint_id AND e.active
     WHERE d.status = 'pending' AND d.next_attempt_at <= now()
     ORDER BY d.next_attempt_at LIMIT greatest(1, least(p_limit, 100)) FOR UPDATE OF d SKIP LOCKED
  ), claimed AS (
    UPDATE crm_deliveries d SET status = 'sending', attempts = d.attempts + 1, next_attempt_at = now() + interval '5 minutes'
     WHERE d.id IN (SELECT x.id FROM due x) RETURNING d.id, d.event, d.payload, d.endpoint_id, d.attempts
  )
  SELECT c.id, c.event, c.payload, e.url, e.secret, c.attempts, e.provider, e.credentials_enc, l.name, l.phone_e164, l.email
    FROM claimed c JOIN crm_endpoints e ON e.id = c.endpoint_id
    LEFT JOIN leads l ON l.org_id = e.org_id AND l.id = nullif(c.payload #>> '{data,lead_id}', '')::uuid;
END $$;
