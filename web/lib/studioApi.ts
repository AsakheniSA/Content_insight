/**
 * POST /api/studio/content — writes flyer text for one insight.
 *
 * The insight is looked up on the server by id, never taken from the request, so the
 * Studio can only write about real insights. Needs the Studio session cookie, and is
 * off unless STUDIO_PASSWORD is set: every call spends Claude credit.
 */

import { hasValidStudioSession, STUDIO_COOKIE } from "./auth.ts";
import { type Meter, newMeter } from "./claude.ts";
import type { Caption } from "./caption.ts";
import { checkFlyerContent, type FlyerContent, type FlyerInsight } from "./flyer.ts";
import { toInsight } from "./model.ts";
import type { TabResult } from "./sheets.ts";
import { budgetMessage, type MonthSpend } from "./studioBudget.ts";
import type { StudioEvent } from "./studioLog.ts";

/** A flyer's id, made in the browser when Irene starts a flyer; ties its log rows together. */
export const FLYER_ID = /^[A-Za-z0-9-]{8,64}$/;

export interface StudioDeps {
  studioPassword: string | undefined;
  readTab: (tab: string) => Promise<TabResult>;
  generate: (insight: FlyerInsight, meter: Meter) => Promise<FlyerContent>;
  log: (event: StudioEvent) => Promise<boolean>;
  spend: () => Promise<MonthSpend>;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export function cookieValue(request: Request, name: string): string | undefined {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

export async function insightForFlyer(id: string, readTab: StudioDeps["readTab"]): Promise<FlyerInsight | null> {
  const insights = (await readTab("insights")).rows.map(toInsight);
  const found = insights.find((i) => i.insight_id === id && i.canonical_question);
  if (!found) return null;
  let painPoints: string[] = [];
  try {
    painPoints = (await readTab("items")).rows
      .filter((r) => (r.insight_id ?? "").trim() === id && (r.pain_point ?? "").trim())
      .map((r) => r.pain_point.trim())
      .filter((p, i, all) => all.indexOf(p) === i)
      .slice(0, 5);
  } catch {
    painPoints = [];
  }
  return {
    insight_id: found.insight_id,
    question: found.canonical_question,
    category: found.category,
    tags: found.tags,
    item_count: found.item_count,
    sources: found.sources,
    pain_points: painPoints,
  };
}

export async function handleFlyerContent(request: Request, deps: StudioDeps): Promise<Response> {
  if (!deps.studioPassword) {
    return json(503, { error: "The Flyer Studio is switched off: STUDIO_PASSWORD is not set." });
  }
  if (!hasValidStudioSession(cookieValue(request, STUDIO_COOKIE), deps.studioPassword)) {
    return json(401, { error: "Sign in to the Flyer Studio first." });
  }
  let body: { insightId?: unknown; flyerId?: unknown };
  try {
    body = await request.json();
  } catch {
    return json(400, { error: "Send JSON with an insightId." });
  }
  const id = typeof body.insightId === "string" ? body.insightId.trim() : "";
  if (!id || id.length > 100) return json(400, { error: "Send JSON with an insightId." });
  const flyerId = typeof body.flyerId === "string" ? body.flyerId : "";
  if (!FLYER_ID.test(flyerId)) return json(400, { error: "Missing flyer id. Reload the page and try again." });

  let insight: FlyerInsight | null;
  try {
    insight = await insightForFlyer(id, deps.readTab);
  } catch {
    return json(502, { error: "The insights could not be read from the spreadsheet." });
  }
  if (!insight) return json(404, { error: "No insight with that id." });

  let blocked: string | null = null;
  try {
    blocked = budgetMessage(await deps.spend());
  } catch {
    blocked = null; // an unreadable sheet does not block the Studio
  }
  if (blocked) return json(429, { error: blocked });

  const meter = newMeter();
  const event = (note?: string): StudioEvent => ({
    flyer_id: flyerId,
    action: "text",
    insight_id: id,
    question: insight.question,
    model: meter.model,
    tokens_in: meter.tokensIn,
    tokens_out: meter.tokensOut,
    cost_usd: meter.usd,
    note,
  });
  try {
    const content = await deps.generate(insight, meter);
    await deps.log(event());
    return json(200, { insightId: id, content, cost_usd: meter.usd });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The flyer text could not be written.";
    if (meter.calls) await deps.log(event(`failed: ${message}`));
    return json(502, { error: message });
  }
}

export interface CaptionDeps {
  studioPassword: string | undefined;
  readTab: (tab: string) => Promise<TabResult>;
  caption: (args: { content: FlyerContent; question: string }, meter: Meter) => Promise<Caption>;
  log: (event: StudioEvent) => Promise<boolean>;
  spend: () => Promise<MonthSpend>;
}

/** POST /api/studio/caption — a post caption for the approved flyer text. */
export async function handleCaption(request: Request, deps: CaptionDeps): Promise<Response> {
  if (!deps.studioPassword) {
    return json(503, { error: "The Flyer Studio is switched off: STUDIO_PASSWORD is not set." });
  }
  if (!hasValidStudioSession(cookieValue(request, STUDIO_COOKIE), deps.studioPassword)) {
    return json(401, { error: "Sign in to the Flyer Studio first." });
  }
  let body: { content?: unknown; flyerId?: unknown; insightId?: unknown };
  try {
    body = await request.json();
  } catch {
    return json(400, { error: "Send JSON." });
  }
  const checked = checkFlyerContent(body.content);
  if (!checked.ok) return json(400, { error: `The flyer text is not approved yet: ${checked.problems[0]}` });
  const flyerId = typeof body.flyerId === "string" ? body.flyerId : "";
  if (!FLYER_ID.test(flyerId)) return json(400, { error: "Missing flyer id. Reload the page and try again." });
  const insightId = typeof body.insightId === "string" ? body.insightId.trim().slice(0, 100) : "";

  let blocked: string | null = null;
  try {
    blocked = budgetMessage(await deps.spend());
  } catch {
    blocked = null;
  }
  if (blocked) return json(429, { error: blocked });

  let question = "";
  try {
    question = insightId ? (await insightForFlyer(insightId, deps.readTab))?.question ?? "" : "";
  } catch {
    question = "";
  }
  const meter = newMeter();
  const event = (note?: string): StudioEvent => ({
    flyer_id: flyerId,
    action: "caption",
    insight_id: insightId,
    question,
    model: meter.model,
    tokens_in: meter.tokensIn,
    tokens_out: meter.tokensOut,
    cost_usd: meter.usd,
    note,
  });
  try {
    const caption = await deps.caption({ content: checked.content, question }, meter);
    await deps.log(event());
    return json(200, { ...caption, cost_usd: meter.usd });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The caption could not be written.";
    if (meter.calls) await deps.log(event(`failed: ${message}`));
    return json(502, { error: message });
  }
}
