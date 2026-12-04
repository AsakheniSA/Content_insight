/**
 * Studio spend and history, read from the sheet.
 *
 * Studio spend counts against the same monthly Claude cap as the pipeline
 * (config/budget.yaml → monthly_caps.claude_usd; a test keeps the two in step). The
 * pipeline adds the `flyers` tab's costs to its own ledger, and the Studio adds the
 * pipeline's run costs to its own check, so neither can spend the other's share.
 */

import type { FlyerContent } from "./flyer.ts";
import { decodeDesign } from "./studioLog.ts";
import type { Row, TabResult } from "./sheets.ts";
import { todaySast } from "./dates.ts";

export const CLAUDE_MONTHLY_CAP_USD = 25.0;

export interface MonthSpend {
  month: string; // YYYY-MM (South African time)
  pipeline: number;
  studio: number;
  total: number;
  cap: number;
  /** False when a tab could not be read: the figures may be low. */
  complete: boolean;
}

const money = (cell: string | undefined) => {
  const n = Number((cell ?? "").trim());
  return Number.isFinite(n) && n > 0 ? n : 0;
};
// Like the pipeline's ledger, spend is dated by the timestamp's own (UTC) date.
const inMonth = (stamp: string | undefined, month: string) => (stamp ?? "").trim().slice(0, 7) === month;

export async function monthSpend(readTab: (tab: string) => Promise<TabResult>, now: Date = new Date()): Promise<MonthSpend> {
  const month = todaySast(now).slice(0, 7);
  let complete = true;
  const rows = async (tab: string): Promise<Row[]> => {
    try {
      return (await readTab(tab)).rows;
    } catch {
      complete = false;
      return [];
    }
  };
  const [runs, flyers] = await Promise.all([rows("runs"), rows("flyers")]);
  const pipeline = runs.filter((r) => inMonth(r.started_at, month)).reduce((sum, r) => sum + money(r.est_cost_usd), 0);
  const studio = flyers.filter((r) => inMonth(r.logged_at, month)).reduce((sum, r) => sum + money(r.cost_usd), 0);
  return { month, pipeline, studio, total: pipeline + studio, cap: CLAUDE_MONTHLY_CAP_USD, complete };
}

/** Whether the Studio may spend more this month. An unreadable sheet does not block it. */
export function budgetMessage(spend: MonthSpend): string | null {
  if (spend.total < spend.cap) return null;
  return `This month's Claude budget is used up (about $${spend.total.toFixed(2)} of $${spend.cap.toFixed(2)}, pipeline and Studio together). It resets on the 1st; to raise it, change monthly_caps.claude_usd in config/budget.yaml and CLAUDE_MONTHLY_CAP_USD in web/lib/studioBudget.ts.`;
}

export interface SavedFlyer {
  flyer_id: string;
  saved_at: string;
  insight_id: string;
  question: string;
  size: string;
  direction: string;
  headline: string;
  content: FlyerContent | null;
  caption: string;
  html: string;
  cost_usd: number;
  revisions: number;
}

function parseContent(cell: string | undefined): FlyerContent | null {
  try {
    const value = JSON.parse(cell ?? "");
    return value && typeof value.headline === "string" && Array.isArray(value.points) ? (value as FlyerContent) : null;
  } catch {
    return null;
  }
}

function captionOf(cell: string | undefined): string {
  try {
    const value = JSON.parse(cell ?? "");
    return typeof value?.caption === "string" ? value.caption : "";
  } catch {
    return "";
  }
}

/** Saved flyers, newest first: the latest save of each flyer, with its total cost. */
export function savedFlyers(rows: Row[]): SavedFlyer[] {
  const cost = new Map<string, number>();
  const revisions = new Map<string, number>();
  const latest = new Map<string, Row>();
  for (const row of rows) {
    const id = (row.flyer_id ?? "").trim();
    if (!id) continue;
    cost.set(id, (cost.get(id) ?? 0) + money(row.cost_usd));
    if (row.action === "revise") revisions.set(id, (revisions.get(id) ?? 0) + 1);
    if (row.action === "saved" && (!latest.has(id) || (row.logged_at ?? "") >= (latest.get(id)?.logged_at ?? ""))) {
      latest.set(id, row);
    }
  }
  return [...latest.values()]
    .map((row) => {
      const id = row.flyer_id.trim();
      return {
        flyer_id: id,
        saved_at: (row.logged_at ?? "").trim(),
        insight_id: (row.insight_id ?? "").trim(),
        question: (row.question ?? "").trim(),
        size: (row.size ?? "").trim(),
        direction: (row.direction ?? "").trim(),
        headline: (row.headline ?? "").trim(),
        content: parseContent(row.content_json),
        caption: captionOf(row.content_json),
        html: decodeDesign(row.design_html),
        cost_usd: cost.get(id) ?? 0,
        revisions: revisions.get(id) ?? 0,
      };
    })
    .sort((a, b) => b.saved_at.localeCompare(a.saved_at));
}
