/**
 * The Studio's design routes:
 *   POST /api/studio/design   — one flyer design (photo + approved text + direction);
 *   POST /api/studio/review   — render a design and let Claude check and fix it;
 *   POST /api/studio/revise   — apply one change asked for in plain words;
 *   POST /api/studio/download — save the flyer to history, and render it as PNG or PDF.
 *
 * Every route needs the Studio session and STUDIO_PASSWORD, and re-checks the approved
 * text on the server. Routes that call Claude refuse once the month's Claude budget is
 * used up, and log their estimated cost to the sheet's `flyers` tab.
 */

import { hasValidStudioSession, STUDIO_COOKIE } from "./auth.ts";
import { type Meter, newMeter } from "./claude.ts";
import { checkFlyerContent, type FlyerContent } from "./flyer.ts";
import { DIRECTIONS, type DirectionKey, MAX_INSTRUCTION, sanitizeDesignHtml, SIZES, type SizeKey } from "./flyerDesign.ts";
import type { Photo, Review, Revision } from "./flyerDesignGenerate.ts";
import type { DownloadFormat, Rendered } from "./flyerRender.ts";
import { CAPTION_MAX_SAVED } from "./caption.ts";
import { budgetMessage, type MonthSpend } from "./studioBudget.ts";
import type { StudioEvent } from "./studioLog.ts";
import { cookieValue, FLYER_ID } from "./studioApi.ts";

/** Base64 of the photo: the browser shrinks it first, so this is generous. */
export const MAX_PHOTO_BASE64 = 3_000_000;
export const MAX_HTML = 120_000;

export interface DesignDeps {
  studioPassword: string | undefined;
  design: (args: { content: FlyerContent; size: SizeKey; direction: DirectionKey; photo: Photo }, meter: Meter) => Promise<string>;
  render: (html: string, photoDataUrl: string, size: SizeKey, format: DownloadFormat) => Promise<Rendered>;
  review: (args: { html: string; content: FlyerContent; size: SizeKey; photo: Photo; renderedPng: Buffer }, meter: Meter) => Promise<Review>;
  revise: (args: { html: string; content: FlyerContent; size: SizeKey; photo: Photo; instruction: string }, meter: Meter) => Promise<Revision>;
  log: (event: StudioEvent) => Promise<boolean>;
  spend: () => Promise<MonthSpend>;
  /** The insight's question, for the history; "" when it cannot be found. */
  question: (insightId: string) => Promise<string>;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

interface Request_ {
  content: FlyerContent;
  size: SizeKey;
  photo: Photo;
  flyerId: string;
  insightId: string;
  body: Record<string, unknown>;
}

type Parsed = { ok: true; req: Request_ } | { ok: false; response: Response };

async function parse(request: Request, deps: Pick<DesignDeps, "studioPassword">): Promise<Parsed> {
  const fail = (status: number, error: string): Parsed => ({ ok: false, response: json(status, { error }) });
  if (!deps.studioPassword) return fail(503, "The Flyer Studio is switched off: STUDIO_PASSWORD is not set.");
  if (!hasValidStudioSession(cookieValue(request, STUDIO_COOKIE), deps.studioPassword)) {
    return fail(401, "Sign in to the Flyer Studio first.");
  }
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return fail(400, "Send JSON.");
  }
  const checked = checkFlyerContent(body.content);
  if (!checked.ok) return fail(400, `The flyer text is not approved yet: ${checked.problems[0]}`);
  const size = String(body.size ?? "") as SizeKey;
  if (!(size in SIZES)) return fail(400, "Unknown flyer size.");
  const photo = body.photo as Partial<Photo> | undefined;
  if (
    !photo ||
    !["image/jpeg", "image/png", "image/webp"].includes(String(photo.media_type)) ||
    typeof photo.data !== "string" ||
    !/^[A-Za-z0-9+/=]+$/.test(photo.data) ||
    photo.data.length > MAX_PHOTO_BASE64
  ) {
    return fail(400, "Attach a JPEG, PNG or WebP photo (under about 2 MB after resizing).");
  }
  const flyerId = typeof body.flyerId === "string" ? body.flyerId : "";
  if (!FLYER_ID.test(flyerId)) return fail(400, "Missing flyer id. Reload the page and try again.");
  const insightId = typeof body.insightId === "string" ? body.insightId.trim().slice(0, 100) : "";
  return { ok: true, req: { content: checked.content, size, photo: photo as Photo, flyerId, insightId, body } };
}

function htmlFrom(body: Record<string, unknown>): string {
  const html = typeof body.html === "string" ? sanitizeDesignHtml(body.html) : "";
  return html && html.length <= MAX_HTML ? html : "";
}

/** Refuse when the month's Claude budget is spent. A read failure does not block. */
async function overBudget(deps: DesignDeps): Promise<Response | null> {
  let message: string | null = null;
  try {
    message = budgetMessage(await deps.spend());
  } catch {
    message = null;
  }
  return message ? json(429, { error: message }) : null;
}

const costFields = (meter: Meter) => ({
  model: meter.model,
  tokens_in: meter.tokensIn,
  tokens_out: meter.tokensOut,
  cost_usd: meter.usd,
});

/** Run one Claude step: budget check, meter, log the cost whether it worked or not. */
async function claudeStep<T>(
  deps: DesignDeps,
  req: Request_,
  event: Omit<StudioEvent, "flyer_id" | "insight_id" | "size">,
  run: (meter: Meter) => Promise<T>,
): Promise<{ ok: true; value: T; meter: Meter } | { ok: false; response: Response }> {
  const blocked = await overBudget(deps);
  if (blocked) return { ok: false, response: blocked };
  const meter = newMeter();
  const base = { ...event, flyer_id: req.flyerId, insight_id: req.insightId, size: req.size };
  try {
    const value = await run(meter);
    await deps.log({ ...base, ...costFields(meter) });
    return { ok: true, value, meter };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Claude could not finish this step.";
    if (meter.calls) await deps.log({ ...base, ...costFields(meter), note: `failed: ${message}` });
    return { ok: false, response: json(502, { error: message }) };
  }
}

export async function handleDesign(request: Request, deps: DesignDeps): Promise<Response> {
  const parsed = await parse(request, deps);
  if (!parsed.ok) return parsed.response;
  const { req } = parsed;
  const direction = String(req.body.direction ?? "") as DirectionKey;
  if (!(direction in DIRECTIONS)) return json(400, { error: "Unknown design direction." });
  const step = await claudeStep(deps, req, { action: "design", direction }, (meter) =>
    deps.design({ content: req.content, size: req.size, direction, photo: req.photo }, meter));
  if (!step.ok) return step.response;
  return json(200, { direction, html: step.value, cost_usd: step.meter.usd });
}

export async function handleReview(request: Request, deps: DesignDeps): Promise<Response> {
  const parsed = await parse(request, deps);
  if (!parsed.ok) return parsed.response;
  const { req } = parsed;
  const html = htmlFrom(req.body);
  if (!html) return json(400, { error: "Send the design's HTML." });

  const dataUrl = `data:${req.photo.media_type};base64,${req.photo.data}`;
  let png: Buffer;
  try {
    png = (await deps.render(html, dataUrl, req.size, "png")).data;
  } catch (error) {
    // No renderer here: the design is fine to use, just unchecked.
    return json(200, { html, reviewed: false, changed: false, problems: [], cost_usd: 0, note: error instanceof Error ? error.message : "Rendering failed." });
  }
  const step = await claudeStep(deps, req, { action: "review" }, (meter) =>
    deps.review({ html, content: req.content, size: req.size, photo: req.photo, renderedPng: png }, meter));
  if (!step.ok) {
    if (step.response.status === 429) return step.response;
    const { error } = (await step.response.json()) as { error: string };
    return json(200, { html, reviewed: false, changed: false, problems: [], cost_usd: 0, note: error });
  }
  const review = step.value;
  return json(200, { html: review.html, reviewed: true, changed: review.changed, problems: review.problems, cost_usd: step.meter.usd });
}

export async function handleRevise(request: Request, deps: DesignDeps): Promise<Response> {
  const parsed = await parse(request, deps);
  if (!parsed.ok) return parsed.response;
  const { req } = parsed;
  const html = htmlFrom(req.body);
  if (!html) return json(400, { error: "Send the design's HTML." });
  const instruction = typeof req.body.instruction === "string" ? req.body.instruction.trim() : "";
  if (!instruction) return json(400, { error: "Say what you would like changed." });
  if (instruction.length > MAX_INSTRUCTION) return json(400, { error: `Keep the change under ${MAX_INSTRUCTION} characters.` });

  const step = await claudeStep(deps, req, { action: "revise", note: instruction }, (meter) =>
    deps.revise({ html, content: req.content, size: req.size, photo: req.photo, instruction }, meter));
  if (!step.ok) return step.response;
  return json(200, { done: step.value.done, message: step.value.message, html: step.value.html, cost_usd: step.meter.usd });
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "flyer";
}

export async function handleDownload(request: Request, deps: DesignDeps): Promise<Response> {
  const parsed = await parse(request, deps);
  if (!parsed.ok) return parsed.response;
  const { req } = parsed;
  const html = htmlFrom(req.body);
  if (!html) return json(400, { error: "Send the design's HTML." });
  const format = String(req.body.format ?? "");
  if (!["png", "pdf", "none"].includes(format)) return json(400, { error: "Choose PNG or PDF." });
  const direction = String(req.body.direction ?? "");
  // Irene may have edited the caption freely; keep it as plain text, within Instagram's limit.
  const caption = typeof req.body.caption === "string"
    ? req.body.caption.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").trim().slice(0, CAPTION_MAX_SAVED)
    : "";

  // Save first, so the flyer is in the history even if rendering fails.
  let question = "";
  try {
    question = req.insightId ? await deps.question(req.insightId) : "";
  } catch {
    question = "";
  }
  const saved = await deps.log({
    flyer_id: req.flyerId,
    action: "saved",
    insight_id: req.insightId,
    question,
    size: req.size,
    direction: direction in DIRECTIONS ? direction : "",
    content: req.content,
    caption: caption || undefined,
    design_html: html,
    note: format === "none" ? "saved" : `downloaded ${format}`,
  });
  if (format === "none") return json(200, { saved });

  let rendered: Rendered;
  try {
    rendered = await deps.render(html, `data:${req.photo.media_type};base64,${req.photo.data}`, req.size, format as DownloadFormat);
  } catch (error) {
    return json(503, {
      error: `${error instanceof Error ? error.message : "The flyer could not be rendered."} Use "Download HTML" instead: open the file in a browser to view or print it.`,
      saved,
    });
  }
  return new Response(new Uint8Array(rendered.data), {
    status: 200,
    headers: {
      "Content-Type": rendered.mime,
      "Content-Disposition": `attachment; filename="tula-${slug(req.content.headline)}.${rendered.ext}"`,
      "Cache-Control": "no-store",
      "X-Flyer-Saved": saved ? "1" : "0",
    },
  });
}
