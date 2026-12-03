/**
 * POST /api/studio/design — one flyer design (photo + approved text + direction).
 * POST /api/studio/review — render that design and let Claude check and fix it.
 *
 * Both need the Studio session and STUDIO_PASSWORD, and re-check the approved text on
 * the server, so nothing but approved, rule-abiding text reaches a design.
 */

import { hasValidStudioSession, STUDIO_COOKIE } from "./auth.ts";
import { checkFlyerContent, type FlyerContent } from "./flyer.ts";
import { DIRECTIONS, type DirectionKey, sanitizeDesignHtml, SIZES, type SizeKey } from "./flyerDesign.ts";
import type { Photo, Review } from "./flyerDesignGenerate.ts";
import { cookieValue } from "./studioApi.ts";

/** Base64 of the photo: the browser shrinks it first, so this is generous. */
export const MAX_PHOTO_BASE64 = 3_000_000;

export interface DesignDeps {
  studioPassword: string | undefined;
  design: (args: { content: FlyerContent; size: SizeKey; direction: DirectionKey; photo: Photo }) => Promise<string>;
  render: (html: string, photoDataUrl: string, size: SizeKey) => Promise<Buffer>;
  review: (args: { html: string; content: FlyerContent; size: SizeKey; photo: Photo; renderedPng: Buffer }) => Promise<Review>;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

type Parsed =
  | { ok: true; content: FlyerContent; size: SizeKey; photo: Photo; body: Record<string, unknown> }
  | { ok: false; response: Response };

async function parse(request: Request, deps: Pick<DesignDeps, "studioPassword">): Promise<Parsed> {
  if (!deps.studioPassword) {
    return { ok: false, response: json(503, { error: "The Flyer Studio is switched off: STUDIO_PASSWORD is not set." }) };
  }
  if (!hasValidStudioSession(cookieValue(request, STUDIO_COOKIE), deps.studioPassword)) {
    return { ok: false, response: json(401, { error: "Sign in to the Flyer Studio first." }) };
  }
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return { ok: false, response: json(400, { error: "Send JSON." }) };
  }
  const checked = checkFlyerContent(body.content);
  if (!checked.ok) {
    return { ok: false, response: json(400, { error: `The flyer text is not approved yet: ${checked.problems[0]}` }) };
  }
  const size = String(body.size ?? "") as SizeKey;
  if (!(size in SIZES)) return { ok: false, response: json(400, { error: "Unknown flyer size." }) };
  const photo = body.photo as Partial<Photo> | undefined;
  if (
    !photo ||
    !["image/jpeg", "image/png", "image/webp"].includes(String(photo.media_type)) ||
    typeof photo.data !== "string" ||
    !/^[A-Za-z0-9+/=]+$/.test(photo.data) ||
    photo.data.length > MAX_PHOTO_BASE64
  ) {
    return { ok: false, response: json(400, { error: "Attach a JPEG, PNG or WebP photo (under about 2 MB after resizing)." }) };
  }
  return { ok: true, content: checked.content, size, photo: photo as Photo, body };
}

export async function handleDesign(request: Request, deps: DesignDeps): Promise<Response> {
  const parsed = await parse(request, deps);
  if (!parsed.ok) return parsed.response;
  const direction = String(parsed.body.direction ?? "") as DirectionKey;
  if (!(direction in DIRECTIONS)) return json(400, { error: "Unknown design direction." });
  try {
    const html = await deps.design({ content: parsed.content, size: parsed.size, direction, photo: parsed.photo });
    return json(200, { direction, html });
  } catch (error) {
    return json(502, { error: error instanceof Error ? error.message : "The design could not be made." });
  }
}

export async function handleReview(request: Request, deps: DesignDeps): Promise<Response> {
  const parsed = await parse(request, deps);
  if (!parsed.ok) return parsed.response;
  const html = typeof parsed.body.html === "string" ? sanitizeDesignHtml(parsed.body.html) : "";
  if (!html || html.length > 120_000) return json(400, { error: "Send the design's HTML." });

  const dataUrl = `data:${parsed.photo.media_type};base64,${parsed.photo.data}`;
  let png: Buffer;
  try {
    png = await deps.render(html, dataUrl, parsed.size);
  } catch (error) {
    // No renderer here: the design is fine to use, just unchecked.
    return json(200, { html, reviewed: false, changed: false, problems: [], note: error instanceof Error ? error.message : "Rendering failed." });
  }
  try {
    const review = await deps.review({ html, content: parsed.content, size: parsed.size, photo: parsed.photo, renderedPng: png });
    return json(200, { html: review.html, reviewed: true, changed: review.changed, problems: review.problems });
  } catch (error) {
    return json(200, { html, reviewed: false, changed: false, problems: [], note: error instanceof Error ? error.message : "The check failed." });
  }
}
