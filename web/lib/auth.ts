/**
 * The optional shared-password gate and the optional feed API token.
 *
 * Both are off unless set: with VIEW_PASSWORD unset the pages are open, and with
 * FEED_API_TOKEN unset so is the API. When set, the session cookie holds an HMAC of a
 * fixed label keyed by VIEW_PASSWORD — never the password itself — so it can't be forged
 * and changing the password signs everyone out. Every comparison is constant-time.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "tula_view";
export const SESSION_DAYS = 30;
const SESSION_LABEL = "tula-insights-view-v1";

export function sessionValue(password: string): string {
  return createHmac("sha256", password).update(SESSION_LABEL).digest("hex");
}

/** Constant-time string comparison (hashing first makes the lengths equal). */
export function safeEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right) && a.length === b.length;
}

export function hasValidSession(cookie: string | undefined, password: string | undefined): boolean {
  if (!password || !cookie) return false;
  return safeEqual(cookie, sessionValue(password));
}

export function passwordMatches(given: string, password: string | undefined): boolean {
  if (!password) return false;
  return safeEqual(given, password);
}

/** The token from `Authorization: Bearer …` or `X-Feed-Token: …`. */
export function tokenFrom(headers: Headers): string {
  const auth = headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (match) return match[1].trim();
  return (headers.get("x-feed-token") ?? "").trim();
}

/** Only same-site paths, so a crafted login link can't send people elsewhere. */
export function safeNext(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  return value;
}

// --- the Flyer Studio ----------------------------------------------------------------
// A separate password from VIEW_PASSWORD: the Studio spends Claude credit, so it is
// locked even when the rest of the dashboard is open, and off when unset.

export const STUDIO_COOKIE = "tula_studio";
const STUDIO_LABEL = "tula-insights-studio-v1";

export function studioSessionValue(password: string): string {
  return createHmac("sha256", password).update(STUDIO_LABEL).digest("hex");
}

export function hasValidStudioSession(cookie: string | undefined, password: string | undefined): boolean {
  if (!password || !cookie) return false;
  return safeEqual(cookie, studioSessionValue(password));
}
