/**
 * "Open in Claude": turns an insight into a brief and a claude.ai link that starts a new
 * chat with that brief. The post itself is then made in Claude with the Tula design system
 * (voice, post steps, colours, type, logo), so the whole team works from the same rules.
 */

import { label } from "./model.ts";

/** The Tula design system in Claude. Teammates can open it only once it is shared with them. */
export const DESIGN_SYSTEM_URL = "https://claude.ai/artifact/QD3EDedpFvaRcDkNM3BiKd";

/** A new Claude chat; `q` fills in the first message. */
export const CLAUDE_NEW_CHAT = "https://claude.ai/new";

export const MAX_EVIDENCE = 3;
const MAX_FIELD = 400;

export interface BriefInput {
  insight_id: string;
  question: string;
  category: string;
  tags: string[];
  suggested_angle: string;
  evidence_urls: string[];
}

function clip(text: string, max = MAX_FIELD): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

/** The first message of the Claude chat: the insight, then how to work through the post steps. */
export function claudeBrief(i: BriefInput): string {
  const lines = ["Make a Tula social post from this insight.", "", `Pet parents are asking: ${clip(i.question)}`];
  lines.push(`Category: ${label(i.category)}`);
  if (i.tags.length) lines.push(`Tags: ${i.tags.join(", ")}`);
  if (i.suggested_angle.trim()) lines.push(`Angle: ${clip(i.suggested_angle)}`);
  const urls = i.evidence_urls.filter((u) => /^https?:\/\//.test(u)).slice(0, MAX_EVIDENCE);
  if (urls.length) lines.push("Where it came up:", ...urls.map((u) => `- ${u}`));
  lines.push(`Insight id: ${i.insight_id}`);
  lines.push(
    "",
    "How to work (start designing straight away, don't stop to ask me first):",
    `1. Use the Tula design system: ${DESIGN_SYSTEM_URL}. Read its README.md, voice.md and posts.md first and follow them, along with this project's own instructions and files if the chat is in a project.`,
    "2. Work out the think-first brief, then pitch concepts from safe to bold (usually four to eight) in at least two formats, with at least one wildcard. Be inventive: callouts, carousels, comparisons, her week as a calendar, cut-outs, drawn ideas, or a form you invent. The brand is fixed, the idea is free (posts.md). Show both in a few lines.",
    "3. Then design every concept on one Design canvas with the Tula design system, 1080×1350, each with its own layout. Facts on the image only from a verified source.",
    "4. If I attach a photo, use it wherever it fits, read it first and treat it the Tula way (posts.md, Step 3). For a picture you don't have, leave a labelled slot and write a prompt for our image tool.",
    "5. Captions come last, only when I ask.",
  );
  return lines.join("\n");
}

/** The claude.ai link that opens a new chat with the brief filled in. */
export function claudeUrl(brief: string, base: string = CLAUDE_NEW_CHAT): string {
  return `${base}?q=${encodeURIComponent(brief)}`;
}

const PROJECT_URL = /^https:\/\/claude\.ai\/project\/[A-Za-z0-9-]{8,64}\/?$/;

/**
 * Where the button opens: the team's Claude project when CLAUDE_PROJECT_URL holds its link
 * (so the chat also follows the project's own instructions and files), else a plain new chat.
 * Kept in a setting, not in the code, because this repository is public.
 */
export function claudeChatBase(value: string | undefined = process.env.CLAUDE_PROJECT_URL): string {
  const url = (value ?? "").trim();
  return PROJECT_URL.test(url) ? url.replace(/\/$/, "") : CLAUDE_NEW_CHAT;
}
