import "server-only";
import type { GoogleClient } from "@voiceai/providers";

/** The Google sign-in settings from the environment, or null when this server has none (the Connect button then says so). */
export function googleClient(req: Request): GoogleClient | null {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const base = (process.env.APP_URL?.trim() || new URL(req.url).origin).replace(/\/$/, "");
  return { clientId, clientSecret, redirectUri: process.env.GOOGLE_REDIRECT_URI?.trim() || `${base}/api/calendar/callback` };
}
