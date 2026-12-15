import { NextResponse, type NextRequest } from "next/server";
import { RateLimiter } from "@voiceai/shared";
import { cookieOptions, SESSION_COOKIE, SESSION_TTL_S, IMPERSONATION_TTL_S, signToken, verifyToken, type SessionClaims } from "./lib/session";

// Brand images are static and shown on the login page, so they must load before sign-in.
// The phone app has no browser session: it sends its own device token, which each /api/mobile route checks itself.
// Voice files are fetched by the TTS server, not a browser; the route itself checks a signed address.
const PUBLIC = [/^\/api\/sms\/email-inbound$/, /^\/login$/, /^\/forgot-password$/, /^\/reset-password$/, /^\/api\/auth\/(forgot|reset)$/, /^\/robots\.txt$/, /^\/widget\.js$/, /^\/widget\/frame$/, /^\/api\/widget\/session$/, /^\/api\/health$/, /^\/api\/billing\/(razorpay|cashfree|stripe|paypal|paystack|flutterwave|cryptomus)-webhook$/, /^\/api\/auth\/(login|mfa\/.*)$/, /^\/brand\/[\w.-]+\.png$/, /^\/icon\.png$/, /^\/worklets\/[\w.-]+\.js$/, /^\/api\/mobile\/(register|me|calls|leads|check-call)$/, /^\/api\/mobile\/calls\/[^/]+\/recording$/, /^\/api\/internal\/voice-files\/[0-9a-f]{64}\/[0-9a-f-]{36}(\.[a-z]{2})?\.safetensors$/];

// Per address, per server. Sign-in is tight (the account lockout already stops guessing one account; this stops one address trying many).
// The address comes from X-Forwarded-For, which only a trusted proxy in front sets; otherwise it can be forged, so this is a brake, not the only lock.
const authLimiter = new RateLimiter(20, 60_000);
const apiLimiter = new RateLimiter(600, 60_000);

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/api/") || pathname === "/login" || pathname === "/forgot-password" || pathname === "/reset-password") {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
    const gate = /^\/api\/auth\//.test(pathname) || pathname === "/login" || pathname === "/forgot-password" || pathname === "/reset-password" ? authLimiter.take(`auth:${ip}`) : apiLimiter.take(`api:${ip}`);
    if (!gate.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "retry-after": String(gate.retryAfterS) } });
  }
  const claims = await verifyToken<SessionClaims>(req.cookies.get(SESSION_COOKIE)?.value, "session");

  if (!claims) {
    // An API token (va_…) has no cookie; the route itself checks it (requireUser), so let a token-shaped request through to be validated there.
    if (pathname.startsWith("/api/") && /^Bearer va_[A-Za-z0-9_-]{40,}$/.test(req.headers.get("authorization") ?? "")) return NextResponse.next();
    if (PUBLIC.some((p) => p.test(pathname))) return NextResponse.next();
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
    return NextResponse.redirect(new URL("/login", req.url));
  }

  // Slide the idle window.
  const res = NextResponse.next();
  // Acting as someone else keeps its marker and lasts at most an hour of inactivity.
  const ttl = claims.impBy ? IMPERSONATION_TTL_S : SESSION_TTL_S;
  res.cookies.set(SESSION_COOKIE, await signToken({ sub: claims.sub, org: claims.org, ...(claims.impBy && claims.impOrg ? { impBy: claims.impBy, impOrg: claims.impOrg } : {}) }, ttl, "session"), cookieOptions(ttl));
  return res;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
