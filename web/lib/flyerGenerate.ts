/**
 * Calls Claude to write flyer text. Server-side only: the API key never reaches the
 * browser. One retry with the reasons when the reply breaks a rule.
 */

import { askJson, type Meter, STUDIO_MODEL, type StudioClient, studioClient } from "./claude.ts";
import {
  checkFlyerContent,
  FLYER_JSON_SCHEMA,
  FLYER_SYSTEM_PROMPT,
  type FlyerContent,
  type FlyerInsight,
  flyerUserPrompt,
} from "./flyer.ts";

export const FLYER_MODEL = STUDIO_MODEL;

export class FlyerError extends Error {}

/** The slice of the SDK this file uses, so tests can pass a fake. */
export type FlyerClient = StudioClient;

const ask = (c: FlyerClient, prompt: string, meter?: Meter) =>
  askJson(c, { system: FLYER_SYSTEM_PROMPT, content: prompt, schema: FLYER_JSON_SCHEMA, maxTokens: 8000 }, meter);

export async function generateFlyerContent(
  insight: FlyerInsight,
  c: FlyerClient = studioClient(),
  meter?: Meter,
): Promise<FlyerContent> {
  const prompt = flyerUserPrompt(insight);
  const first = checkFlyerContent(await ask(c, prompt, meter));
  if (first.ok) return first.content;

  const retryPrompt = `${prompt}\n\nYour previous attempt broke these rules; fix every one:\n${first.problems.map((p) => `- ${p}`).join("\n")}`;
  const second = checkFlyerContent(await ask(c, retryPrompt, meter));
  if (second.ok) return second.content;
  throw new FlyerError(`The flyer text did not meet the rules after a retry: ${second.problems.join(" ")}`);
}
