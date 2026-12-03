/**
 * Calls Claude to write flyer text. Server-side only: the API key never reaches the
 * browser. One retry with the reasons when the reply breaks a rule.
 */

import Anthropic from "@anthropic-ai/sdk";
import {
  checkFlyerContent,
  FLYER_JSON_SCHEMA,
  FLYER_SYSTEM_PROMPT,
  type FlyerContent,
  type FlyerInsight,
  flyerUserPrompt,
} from "./flyer.ts";

export const FLYER_MODEL = "claude-opus-5-5";

export class FlyerError extends Error {}

/** The slice of the SDK this file uses, so tests can pass a fake. */
export interface FlyerClient {
  beta: { messages: { create: (params: Record<string, unknown>) => Promise<unknown> } };
}

let client: FlyerClient | null = null;

function defaultClient(): FlyerClient {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new FlyerError("ANTHROPIC_API_KEY is not set on the server, so flyer text cannot be written.");
  }
  if (!client) client = new Anthropic() as unknown as FlyerClient;
  return client;
}

interface Reply {
  stop_reason?: string | null;
  content?: { type: string; text?: string }[];
}

async function ask(c: FlyerClient, prompt: string): Promise<unknown> {
  let reply: Reply;
  try {
    reply = (await c.beta.messages.create({
      model: FLYER_MODEL,
      max_tokens: 8000,
      // If Opus declines on policy grounds, Anthropic retries on its default fallback model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: FLYER_SYSTEM_PROMPT,
      output_config: { effort: "medium", format: { type: "json_schema", schema: FLYER_JSON_SCHEMA } },
      messages: [{ role: "user", content: prompt }],
    })) as Reply;
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown";
    throw new FlyerError(`Claude could not be reached (${name}). Try again in a minute.`);
  }
  if (reply.stop_reason === "refusal") throw new FlyerError("Claude declined to write this flyer.");
  if (reply.stop_reason === "max_tokens") throw new FlyerError("Claude's reply was cut short. Try again.");
  const text = (reply.content ?? []).find((b) => b.type === "text")?.text ?? "";
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function generateFlyerContent(
  insight: FlyerInsight,
  c: FlyerClient = defaultClient(),
): Promise<FlyerContent> {
  const prompt = flyerUserPrompt(insight);
  const first = checkFlyerContent(await ask(c, prompt));
  if (first.ok) return first.content;

  const retryPrompt = `${prompt}\n\nYour previous attempt broke these rules; fix every one:\n${first.problems.map((p) => `- ${p}`).join("\n")}`;
  const second = checkFlyerContent(await ask(c, retryPrompt));
  if (second.ok) return second.content;
  throw new FlyerError(`The flyer text did not meet the rules after a retry: ${second.problems.join(" ")}`);
}
