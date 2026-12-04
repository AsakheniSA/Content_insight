/**
 * One place that calls Claude for the Flyer Studio: structured JSON out, the
 * server-side refusal fallback on, plain errors back. Server-side only.
 */

import Anthropic from "@anthropic-ai/sdk";

export const STUDIO_MODEL = "claude-opus-5-5";

export class StudioError extends Error {}

/** The slice of the SDK used here, so tests can pass a fake. */
export interface StudioClient {
  beta: { messages: { create: (params: Record<string, unknown>) => Promise<unknown> } };
}

let client: StudioClient | null = null;

export function studioClient(): StudioClient {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new StudioError("ANTHROPIC_API_KEY is not set on the server, so the Studio cannot reach Claude.");
  }
  if (!client) client = new Anthropic() as unknown as StudioClient;
  return client;
}

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface Reply {
  model?: string;
  stop_reason?: string | null;
  content?: { type: string; text?: string }[];
  usage?: Usage;
}

/**
 * US$ per million tokens, from the Claude API reference (Opus 5.5 checked 2026-12-04;
 * re-check against Anthropic's pricing page when touching these). The fallback models
 * are listed because a declined request is retried on one of them and billed at its rate.
 */
export const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
};
/** Unknown model: price it as the dearest listed one, so spend is never under-counted. */
const DEAREST = { input: 5, output: 25, cacheRead: 0.5 };

/** Running cost of one Studio request (it may make several Claude calls). */
export interface Meter {
  usd: number;
  tokensIn: number;
  tokensOut: number;
  calls: number;
  model: string;
}

export const newMeter = (): Meter => ({ usd: 0, tokensIn: 0, tokensOut: 0, calls: 0, model: STUDIO_MODEL });

/** Estimated cost of one reply. Cache writes are priced at 1.25× input, as Anthropic bills them. */
export function costOf(usage: Usage | undefined, model: string | undefined): number {
  const price = (model && PRICES[model]) || DEAREST;
  // A fallback inside the call can bill at a dearer rate than Opus 5.5: take the higher.
  const rate = PRICES[STUDIO_MODEL].input >= price.input ? PRICES[STUDIO_MODEL] : price;
  const u = usage ?? {};
  return (
    ((u.input_tokens ?? 0) * rate.input +
      (u.cache_creation_input_tokens ?? 0) * rate.input * 1.25 +
      (u.cache_read_input_tokens ?? 0) * rate.cacheRead +
      (u.output_tokens ?? 0) * rate.output) /
    1_000_000
  );
}

function record(meter: Meter | undefined, reply: Reply) {
  if (!meter) return;
  const u = reply.usage ?? {};
  meter.usd += costOf(u, reply.model);
  meter.tokensIn += (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  meter.tokensOut += u.output_tokens ?? 0;
  meter.calls += 1;
  if (reply.model) meter.model = reply.model;
}

export interface JsonRequest {
  system: string;
  content: unknown[] | string;
  schema: object;
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
}

/** Ask for JSON matching `schema`. Returns the parsed object, or null if it wasn't JSON. */
export async function askJson(c: StudioClient, req: JsonRequest, meter?: Meter): Promise<unknown> {
  let reply: Reply;
  try {
    reply = (await c.beta.messages.create({
      model: STUDIO_MODEL,
      max_tokens: req.maxTokens ?? 16000,
      // If Opus declines on policy grounds, Anthropic retries on its default fallback model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: req.system,
      output_config: { effort: req.effort ?? "medium", format: { type: "json_schema", schema: req.schema } },
      messages: [{ role: "user", content: req.content }],
    })) as Reply;
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown";
    throw new StudioError(`Claude could not be reached (${name}). Try again in a minute.`);
  }
  // A refused or cut-short reply is still billed.
  record(meter, reply);
  if (reply.stop_reason === "refusal") throw new StudioError("Claude declined this request.");
  if (reply.stop_reason === "max_tokens") throw new StudioError("Claude's reply was cut short. Try again.");
  const text = (reply.content ?? []).find((b) => b.type === "text")?.text ?? "";
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
