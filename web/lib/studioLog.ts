/**
 * The Flyer Studio's log: one row in the sheet's `flyers` tab for every Claude call
 * (with its estimated cost) and every saved flyer (with its text and design).
 *
 * This is the only place the web app writes to the sheet, and it only ever appends to
 * the `flyers` tab. It needs the service account to be an Editor on the sheet (the
 * pipeline's account already is). A failed write never fails the Studio request: the
 * flyer still reaches Irene, and the failure is logged without any content.
 */

import { gunzipSync, gzipSync } from "node:zlib";
import { JWT } from "google-auth-library";
import type { FlyerContent } from "./flyer.ts";
import { parseServiceAccount, SheetError } from "./sheets.ts";

export const FLYERS_TAB = "flyers";
/** Must match FLYERS in src/tula_insights/schema.py (a test checks). */
export const FLYER_COLUMNS = [
  "logged_at",
  "flyer_id",
  "action",
  "insight_id",
  "question",
  "size",
  "direction",
  "model",
  "tokens_in",
  "tokens_out",
  "cost_usd",
  "headline",
  "content_json",
  "design_html",
  "note",
] as const;

export type StudioAction = "text" | "design" | "review" | "revise" | "caption" | "saved";

export interface StudioEvent {
  flyer_id: string;
  action: StudioAction;
  insight_id?: string;
  question?: string;
  size?: string;
  direction?: string;
  model?: string;
  tokens_in?: number;
  tokens_out?: number;
  cost_usd?: number;
  content?: FlyerContent;
  /** The post caption, saved with the flyer (inside content_json). */
  caption?: string;
  design_html?: string;
  note?: string;
}

/** A sheet cell holds at most 50,000 characters. */
const CELL_MAX = 49_000;

/** Designs are stored as-is when they fit a cell, gzipped when that makes them fit, else dropped. */
export function encodeDesign(html: string | undefined): string {
  if (!html) return "";
  if (html.length <= CELL_MAX) return html;
  const packed = `gz:${gzipSync(Buffer.from(html, "utf8")).toString("base64")}`;
  return packed.length <= CELL_MAX ? packed : "";
}

export function decodeDesign(cell: string | undefined): string {
  const text = cell ?? "";
  if (!text.startsWith("gz:")) return text;
  try {
    return gunzipSync(Buffer.from(text.slice(3), "base64")).toString("utf8");
  } catch {
    return "";
  }
}

/** Sheets treats a leading = + - @ as a formula; prefix those so text stays text. */
function cell(value: string | number | undefined): string | number {
  if (value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? value : "";
  return /^[=+\-@]/.test(value) ? `'${value}` : value;
}

export function eventRow(event: StudioEvent, now: Date = new Date()): (string | number)[] {
  const values: Record<(typeof FLYER_COLUMNS)[number], string | number | undefined> = {
    logged_at: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    flyer_id: event.flyer_id,
    action: event.action,
    insight_id: event.insight_id,
    question: event.question?.slice(0, 500),
    size: event.size,
    direction: event.direction,
    model: event.model,
    tokens_in: event.tokens_in,
    tokens_out: event.tokens_out,
    cost_usd: event.cost_usd === undefined ? undefined : Math.round(event.cost_usd * 10_000) / 10_000,
    headline: event.content?.headline,
    content_json: event.content ? JSON.stringify(event.caption ? { ...event.content, caption: event.caption } : event.content) : "",
    design_html: encodeDesign(event.design_html),
    note: event.note?.slice(0, 500),
  };
  return FLYER_COLUMNS.map((c) => cell(values[c]));
}

export interface SheetWriter {
  /** Titles of the sheet's tabs. */
  tabs: () => Promise<string[]>;
  addTab: (title: string, header: string[]) => Promise<void>;
  append: (tab: string, row: (string | number)[]) => Promise<void>;
}

/** The logger around any writer, so it can be tested without Google. */
export function makeStudioLog(writer: SheetWriter, now: () => Date = () => new Date()) {
  let ready: Promise<void> | null = null;
  const ensureTab = () => {
    ready ??= (async () => {
      if (!(await writer.tabs()).includes(FLYERS_TAB)) await writer.addTab(FLYERS_TAB, [...FLYER_COLUMNS]);
    })().catch((error) => {
      ready = null; // try again next time
      throw error;
    });
    return ready;
  };
  return async function log(event: StudioEvent): Promise<boolean> {
    try {
      await ensureTab();
      await writer.append(FLYERS_TAB, eventRow(event, now()));
      return true;
    } catch (error) {
      // No content in the log line: only what failed.
      console.error(`studio.log_failed action=${event.action} error=${error instanceof Error ? error.message.slice(0, 160) : "unknown"}`);
      return false;
    }
  };
}

const WRITE_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
let jwt: JWT | null = null;

function googleWriter(): SheetWriter {
  const base = () => {
    const id = (process.env.SHEET_ID ?? "").trim();
    if (!id) throw new SheetError("SHEET_ID is not set.");
    return `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}`;
  };
  async function call(url: string, init: RequestInit = {}) {
    if (!jwt) {
      const account = parseServiceAccount(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
      jwt = new JWT({ email: account.client_email, key: account.private_key, scopes: [WRITE_SCOPE] });
    }
    const token = (await jwt.getAccessToken()).token;
    if (!token) throw new SheetError("Google returned no access token for the service account.");
    const response = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      cache: "no-store",
    });
    if (!response.ok) {
      const hint = response.status === 403 ? " The service account needs Editor access to the sheet." : "";
      throw new SheetError(`Google Sheets returned HTTP ${response.status}.${hint}`);
    }
    return response.json() as Promise<Record<string, unknown>>;
  }
  return {
    tabs: async () => {
      const body = await call(`${base()}?fields=sheets.properties.title`);
      return ((body.sheets as { properties?: { title?: string } }[]) ?? []).map((s) => s.properties?.title ?? "");
    },
    addTab: async (title, header) => {
      await call(`${base()}:batchUpdate`, {
        method: "POST",
        body: JSON.stringify({ requests: [{ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } }] }),
      });
      await call(`${base()}/values/${encodeURIComponent(`${title}!A1`)}?valueInputOption=RAW`, {
        method: "PUT",
        body: JSON.stringify({ values: [header] }),
      });
    },
    append: async (tab, row) => {
      await call(
        `${base()}/values/${encodeURIComponent(`${tab}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
        { method: "POST", body: JSON.stringify({ values: [row] }) },
      );
    },
  };
}

let logger: ((event: StudioEvent) => Promise<boolean>) | null = null;

/** Append one Studio event to the real sheet. Never throws. */
export function logStudio(event: StudioEvent): Promise<boolean> {
  logger ??= makeStudioLog(googleWriter());
  return logger(event);
}
