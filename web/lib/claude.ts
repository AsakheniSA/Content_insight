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

interface Reply {
  stop_reason?: string | null;
  content?: { type: string; text?: string }[];
}

export interface JsonRequest {
  system: string;
  content: unknown[] | string;
  schema: object;
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
}

/** Ask for JSON matching `schema`. Returns the parsed object, or null if it wasn't JSON. */
export async function askJson(c: StudioClient, req: JsonRequest): Promise<unknown> {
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
  if (reply.stop_reason === "refusal") throw new StudioError("Claude declined this request.");
  if (reply.stop_reason === "max_tokens") throw new StudioError("Claude's reply was cut short. Try again.");
  const text = (reply.content ?? []).find((b) => b.type === "text")?.text ?? "";
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
