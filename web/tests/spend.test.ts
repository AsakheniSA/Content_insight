import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { askJson, costOf, newMeter } from "../lib/claude.ts";
import type { FlyerContent } from "../lib/flyer.ts";
import { budgetMessage, CLAUDE_MONTHLY_CAP_USD, monthSpend, savedFlyers } from "../lib/studioBudget.ts";
import { decodeDesign, encodeDesign, eventRow, FLYER_COLUMNS, makeStudioLog, type SheetWriter } from "../lib/studioLog.ts";
import type { TabResult } from "../lib/sheets.ts";

const CONTENT: FlyerContent = {
  headline: "Choose a carrier your cat feels safe in",
  subheading: "The right carrier makes every trip calmer.",
  points: ["Sturdy latches", "Room to turn around", "Good airflow"],
  tip: "Leave it out at home.",
  call_to_action: "Plan your cat's next trip with Tula",
  small_print: "Check your airline's rules.",
  alternative_headlines: [],
};

// --- cost ------------------------------------------------------------------------------

test("cost is priced per million tokens at Opus 5.5 rates", () => {
  assert.equal(costOf({ input_tokens: 1_000_000, output_tokens: 0 }, "claude-opus-5-5"), 4);
  assert.equal(costOf({ input_tokens: 0, output_tokens: 1_000_000 }, "claude-opus-5-5"), 20);
  assert.equal(costOf({ input_tokens: 10_000, output_tokens: 20_000 }, "claude-opus-5-5"), 0.44);
});

test("a fallback to a dearer model, or an unknown one, is never under-counted", () => {
  assert.equal(costOf({ output_tokens: 1_000_000 }, "claude-opus-4-8"), 25);
  assert.equal(costOf({ output_tokens: 1_000_000 }, "some-future-model"), 25);
  assert.equal(costOf({ output_tokens: 1_000_000 }, "claude-sonnet-5-5"), 20, "a cheaper fallback is still priced at Opus 5.5");
});

test("askJson adds every reply's cost to the meter, refusals included", async () => {
  const meter = newMeter();
  const client = {
    beta: { messages: { create: async () => ({ model: "claude-opus-5-5", stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 2000 }, content: [{ type: "text", text: "{}" }] }) } },
  };
  await askJson(client, { system: "s", content: "c", schema: {} }, meter);
  const refusing = {
    beta: { messages: { create: async () => ({ model: "claude-opus-5-5", stop_reason: "refusal", usage: { input_tokens: 1000, output_tokens: 10 }, content: [] }) } },
  };
  await assert.rejects(askJson(refusing, { system: "s", content: "c", schema: {} }, meter), /declined/);
  assert.equal(meter.calls, 2);
  assert.equal(meter.tokensIn, 2000);
  assert.equal(meter.tokensOut, 2010);
  assert.ok(Math.abs(meter.usd - (0.044 + 0.0042)) < 1e-9);
});

// --- the log ---------------------------------------------------------------------------

test("the web app's flyers columns match the pipeline's schema", () => {
  const schema = readFileSync(new URL("../../src/tula_insights/schema.py", import.meta.url), "utf8");
  const block = schema.slice(schema.indexOf("FLYERS = TabSpec"));
  const columns = [...block.slice(block.indexOf("columns=("), block.indexOf("),\n)")).matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
  assert.deepEqual(columns, [...FLYER_COLUMNS]);
});

test("the Studio's cap matches config/budget.yaml", () => {
  const yaml = readFileSync(new URL("../../config/budget.yaml", import.meta.url), "utf8");
  const cap = Number(/claude_usd:\s*([\d.]+)/.exec(yaml)?.[1]);
  assert.equal(CLAUDE_MONTHLY_CAP_USD, cap);
});

test("a log row follows the columns, rounds cost and keeps text from becoming a formula", () => {
  const row = eventRow({ flyer_id: "f-1", action: "revise", cost_usd: 0.123456, note: "=HYPERLINK(\"x\")", content: CONTENT }, new Date("2026-12-04T10:00:00.123Z"));
  assert.equal(row.length, FLYER_COLUMNS.length);
  const at = (name: (typeof FLYER_COLUMNS)[number]) => row[FLYER_COLUMNS.indexOf(name)];
  assert.equal(at("logged_at"), "2026-12-04T10:00:00Z");
  assert.equal(at("cost_usd"), 0.1235);
  assert.equal(at("note"), "'=HYPERLINK(\"x\")");
  assert.equal(at("headline"), CONTENT.headline);
  assert.deepEqual(JSON.parse(String(at("content_json"))), CONTENT);
});

test("designs too big for one cell are gzipped, and anything still too big is dropped", () => {
  assert.equal(encodeDesign("<div>small</div>"), "<div>small</div>");
  const big = `<div>${"Tula flyer design ".repeat(5000)}</div>`;
  const packed = encodeDesign(big);
  assert.ok(packed.startsWith("gz:") && packed.length < 49_000);
  assert.equal(decodeDesign(packed), big);
  const random = Array.from({ length: 80_000 }, () => String.fromCharCode(33 + Math.floor(Math.random() * 90))).join("");
  assert.equal(encodeDesign(random), "");
  assert.equal(decodeDesign("gz:not-gzip"), "");
});

function fakeWriter(tabs: string[] = []) {
  const calls: string[] = [];
  const rows: (string | number)[][] = [];
  let failAppend = false;
  const writer: SheetWriter = {
    tabs: async () => { calls.push("tabs"); return tabs; },
    addTab: async (title, header) => { calls.push(`add:${title}:${header.length}`); tabs.push(title); },
    append: async (_tab, row) => { if (failAppend) throw new Error("HTTP 403"); rows.push(row); },
  };
  return { writer, calls, rows, fail: () => { failAppend = true; } };
}

test("the log creates the flyers tab once, then appends", async () => {
  const fake = fakeWriter(["runs"]);
  const log = makeStudioLog(fake.writer);
  assert.equal(await log({ flyer_id: "f-1", action: "design", cost_usd: 0.1 }), true);
  assert.equal(await log({ flyer_id: "f-1", action: "review", cost_usd: 0.1 }), true);
  assert.deepEqual(fake.calls, ["tabs", `add:flyers:${FLYER_COLUMNS.length}`]);
  assert.equal(fake.rows.length, 2);
});

test("a failed write never throws", async () => {
  const fake = fakeWriter(["flyers"]);
  fake.fail();
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  try {
    assert.equal(await makeStudioLog(fake.writer)({ flyer_id: "f-1", action: "design" }), false);
  } finally {
    console.error = original;
  }
  assert.equal(errors.length, 1);
});

// --- spend and history -------------------------------------------------------------------

const tabs = (data: Record<string, Record<string, string>[]>) => async (tab: string): Promise<TabResult> => {
  if (!(tab in data)) throw new Error("no such tab");
  return { rows: data[tab], fetchedAt: 0, stale: false };
};

test("month spend adds this month's pipeline runs and Studio calls", async () => {
  const read = tabs({
    runs: [
      { started_at: "2026-12-01T03:00:00Z", est_cost_usd: "1.50" },
      { started_at: "2026-11-30T03:00:00Z", est_cost_usd: "9" },
    ],
    flyers: [
      { logged_at: "2026-12-03T10:00:00Z", cost_usd: "0.4" },
      { logged_at: "2026-12-04T10:00:00Z", cost_usd: "0.1" },
      { logged_at: "2026-11-02T10:00:00Z", cost_usd: "5" },
      { logged_at: "2026-12-04T11:00:00Z", cost_usd: "" },
    ],
  });
  const spend = await monthSpend(read, new Date("2026-12-04T12:00:00Z"));
  assert.equal(spend.month, "2026-12");
  assert.equal(spend.pipeline, 1.5);
  assert.ok(Math.abs(spend.studio - 0.5) < 1e-9);
  assert.equal(spend.complete, true);
  assert.equal(budgetMessage(spend), null);
  assert.match(budgetMessage({ ...spend, total: 25 }) ?? "", /used up/);
});

test("a missing flyers tab just means no Studio spend yet", async () => {
  const spend = await monthSpend(tabs({ runs: [] }), new Date("2026-12-04T12:00:00Z"));
  assert.equal(spend.studio, 0);
  assert.equal(spend.complete, false);
});

test("the history keeps the latest save of each flyer, with its total cost and changes", () => {
  const html = "<div>design</div>";
  const saved = savedFlyers([
    { logged_at: "2026-12-04T09:00:00Z", flyer_id: "a", action: "design", cost_usd: "0.15" },
    { logged_at: "2026-12-04T09:01:00Z", flyer_id: "a", action: "revise", cost_usd: "0.05" },
    { logged_at: "2026-12-04T09:02:00Z", flyer_id: "a", action: "saved", headline: "Old", content_json: JSON.stringify(CONTENT), design_html: "<div>old</div>", size: "portrait" },
    { logged_at: "2026-12-04T09:05:00Z", flyer_id: "a", action: "saved", headline: CONTENT.headline, content_json: JSON.stringify(CONTENT), design_html: encodeDesign(html), size: "portrait", insight_id: "ins1" },
    { logged_at: "2026-12-04T10:00:00Z", flyer_id: "b", action: "saved", headline: "Second", content_json: "not json", design_html: "" },
    { logged_at: "2026-12-04T11:00:00Z", flyer_id: "c", action: "design", cost_usd: "0.2" },
  ]);
  assert.deepEqual(saved.map((f) => f.flyer_id), ["b", "a"], "newest first; unsaved flyers are not listed");
  const a = saved[1];
  assert.equal(a.headline, CONTENT.headline);
  assert.equal(a.html, html);
  assert.equal(a.revisions, 1);
  assert.ok(Math.abs(a.cost_usd - 0.2) < 1e-9);
  assert.equal(a.content?.headline, CONTENT.headline);
  assert.equal(saved[0].content, null);
});
