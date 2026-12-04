/**
 * The two Claude steps of the design engine:
 *  1. design: photo + approved text + direction → one HTML flyer;
 *  2. review: Claude looks at the flyer as it actually rendered and fixes what's wrong.
 * Both retry once when the HTML drops approved text or breaks the rules.
 */

import { askJson, type Meter, StudioError, type StudioClient, studioClient } from "./claude.ts";
import type { FlyerContent } from "./flyer.ts";
import {
  checkDesign,
  DESIGN_JSON_SCHEMA,
  DESIGN_SYSTEM_PROMPT,
  designUserText,
  type DirectionKey,
  REVIEW_JSON_SCHEMA,
  REVIEW_SYSTEM_PROMPT,
  REVISE_JSON_SCHEMA,
  REVISE_SYSTEM_PROMPT,
  reviseUserText,
  sanitizeDesignHtml,
  type SizeKey,
} from "./flyerDesign.ts";

export interface Photo {
  media_type: "image/jpeg" | "image/png" | "image/webp";
  data: string; // base64, no data: prefix
}

const imageBlock = (photo: Photo) => ({ type: "image", source: { type: "base64", media_type: photo.media_type, data: photo.data } });

function htmlOf(value: unknown): string {
  const v = value as { html?: unknown } | null;
  return typeof v?.html === "string" ? sanitizeDesignHtml(v.html) : "";
}

export async function designFlyer(
  args: { content: FlyerContent; size: SizeKey; direction: DirectionKey; photo: Photo },
  c: StudioClient = studioClient(),
  meter?: Meter,
): Promise<string> {
  const text = designUserText(args.content, args.size, args.direction);
  let html = htmlOf(await askJson(c, {
    system: DESIGN_SYSTEM_PROMPT,
    content: [imageBlock(args.photo), { type: "text", text }],
    schema: DESIGN_JSON_SCHEMA,
  }, meter));
  let problems = checkDesign(html, args.content, args.size);
  if (!problems.length) return html;

  html = htmlOf(await askJson(c, {
    system: DESIGN_SYSTEM_PROMPT,
    content: [
      imageBlock(args.photo),
      { type: "text", text: `${text}\n\nYour previous design broke these rules; fix every one:\n${problems.map((p) => `- ${p}`).join("\n")}` },
    ],
    schema: DESIGN_JSON_SCHEMA,
  }, meter));
  problems = checkDesign(html, args.content, args.size);
  if (!problems.length) return html;
  throw new StudioError(`The design did not meet the rules after a retry: ${problems.slice(0, 3).join(" ")}`);
}

export interface Review {
  html: string;
  problems: string[];
  changed: boolean;
}

export async function reviewFlyer(
  args: { html: string; content: FlyerContent; size: SizeKey; photo: Photo; renderedPng: Buffer },
  c: StudioClient = studioClient(),
  meter?: Meter,
): Promise<Review> {
  const result = (await askJson(c, {
    system: REVIEW_SYSTEM_PROMPT,
    content: [
      { type: "text", text: "The original photo:" },
      imageBlock(args.photo),
      { type: "text", text: "The flyer as it rendered:" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: args.renderedPng.toString("base64") } },
      { type: "text", text: `${designUserText(args.content, args.size, "full_bleed").split("\n").slice(3).join("\n")}\n\nThe flyer's HTML:\n<flyer_html>\n${args.html}\n</flyer_html>` },
    ],
    schema: REVIEW_JSON_SCHEMA,
  }, meter)) as { problems?: unknown; changed?: unknown; html?: unknown } | null;

  const problems = Array.isArray(result?.problems) ? result.problems.filter((p): p is string => typeof p === "string").slice(0, 8) : [];
  const fixed = htmlOf(result);
  // Keep the fix only if it still passes every rule; otherwise keep the design as it was.
  if (result?.changed === true && fixed && !checkDesign(fixed, args.content, args.size).length) {
    return { html: fixed, problems, changed: true };
  }
  return { html: args.html, problems, changed: false };
}

export interface Revision {
  done: boolean;
  message: string;
  html: string;
}

/** Apply one plain-words change. The approved text and every rule still hold; one retry if not. */
export async function reviseFlyer(
  args: { html: string; content: FlyerContent; size: SizeKey; photo: Photo; instruction: string },
  c: StudioClient = studioClient(),
  meter?: Meter,
): Promise<Revision> {
  const text = reviseUserText(args.content, args.size, args.html, args.instruction);
  let note = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = (await askJson(c, {
      system: REVISE_SYSTEM_PROMPT,
      content: [imageBlock(args.photo), { type: "text", text: note ? `${text}\n\n${note}` : text }],
      schema: REVISE_JSON_SCHEMA,
    }, meter)) as { can_do?: unknown; message?: unknown; html?: unknown } | null;
    const message = typeof result?.message === "string" ? result.message.slice(0, 300) : "";
    if (result?.can_do !== true) {
      return { done: false, message: message || "That change could not be made to the design.", html: args.html };
    }
    const html = htmlOf(result);
    const problems = checkDesign(html, args.content, args.size);
    if (!problems.length) return { done: true, message: message || "Done.", html };
    note = `Your previous revision broke these rules; fix every one:\n${problems.map((p) => `- ${p}`).join("\n")}`;
  }
  throw new StudioError("The change could not be made without breaking the flyer's rules. Try wording it differently.");
}
