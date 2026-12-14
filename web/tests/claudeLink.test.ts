import assert from "node:assert/strict";
import { test } from "node:test";
import { brandProblems } from "../lib/brand.ts";
import { CLAUDE_NEW_CHAT, DESIGN_SYSTEM_URL, MAX_EVIDENCE, claudeBrief, claudeChatBase, claudeUrl } from "../lib/claudeLink.ts";

const insight = {
  insight_id: "59e7bcf0aae0810c",
  question: "What should I do with my pets when I go on holiday?",
  category: "sitters_boarding",
  tags: ["holiday", "cats"],
  suggested_angle: "Weigh sitters against boarding, especially for a cat left alone.",
  evidence_urls: ["https://reddit.com/r/a/1", "not a url", "https://reddit.com/r/a/2", "https://reddit.com/r/a/3", "https://reddit.com/r/a/4"],
};

test("the brief carries the insight and the design system", () => {
  const brief = claudeBrief(insight);
  assert.match(brief, /Pet parents are asking: What should I do with my pets when I go on holiday\?/);
  assert.match(brief, /Category: Sitters boarding/);
  assert.match(brief, /Tags: holiday, cats/);
  assert.match(brief, /Angle: Weigh sitters/);
  assert.match(brief, /Insight id: 59e7bcf0aae0810c/);
  assert.ok(brief.includes(DESIGN_SYSTEM_URL));
  assert.match(brief, /Captions come last/);
});

test("the brief asks Claude to start designing without waiting", () => {
  const brief = claudeBrief(insight);
  assert.match(brief, /start designing straight away/);
  assert.match(brief, /design every concept on one Design canvas/);
  assert.ok(!/check in with me|when I say go/i.test(brief));
});

test("the brief asks for creative concepts in more than one format, not fixed A to E", () => {
  const brief = claudeBrief(insight);
  assert.match(brief, /concepts from safe to bold/);
  assert.match(brief, /at least two formats, with at least one wildcard/);
  assert.match(brief, /The brand is fixed, the idea is free/);
  assert.ok(!/A to E/.test(brief));
});

test("the brief asks for the attached photo and an image prompt for missing pictures", () => {
  const brief = claudeBrief(insight);
  assert.match(brief, /If I attach a photo, use it/);
  assert.match(brief, /write a prompt for our image tool/);
});

test("the brief keeps only real links, at most three", () => {
  const brief = claudeBrief(insight);
  assert.equal((brief.match(/^- https:/gm) ?? []).length, MAX_EVIDENCE);
  assert.ok(!brief.includes("not a url"));
});

test("empty fields are left out and long ones are clipped", () => {
  const brief = claudeBrief({ ...insight, tags: [], suggested_angle: " ", evidence_urls: [], question: "x".repeat(900) });
  assert.ok(!brief.includes("Tags:"));
  assert.ok(!brief.includes("Angle:"));
  assert.ok(!brief.includes("Where it came up"));
  assert.ok(brief.split("\n")[2].length < 450);
});

test("the brief's own wording follows the brand rules", () => {
  assert.deepEqual(brandProblems("brief", claudeBrief({ ...insight, question: "Q", suggested_angle: "" })), []);
});

test("the link opens a new chat with the brief filled in", () => {
  const brief = claudeBrief(insight);
  const url = new URL(claudeUrl(brief));
  assert.equal(`${url.origin}${url.pathname}`, CLAUDE_NEW_CHAT);
  assert.equal(url.searchParams.get("q"), brief);
  assert.ok(claudeUrl(brief).length < 4000, "short enough for a link");
});

test("the button opens the team's Claude project when its link is set", () => {
  assert.equal(claudeChatBase("https://claude.ai/project/0199a1b2-c3d4-7e8f-9a0b-1c2d3e4f5a6b"), "https://claude.ai/project/0199a1b2-c3d4-7e8f-9a0b-1c2d3e4f5a6b");
  assert.equal(claudeChatBase(" https://claude.ai/project/0199a1b2-c3d4/ "), "https://claude.ai/project/0199a1b2-c3d4");
  assert.equal(claudeUrl("hi", claudeChatBase("https://claude.ai/project/0199a1b2-c3d4")), "https://claude.ai/project/0199a1b2-c3d4?q=hi");
});

test("anything that is not a claude.ai project link falls back to a new chat", () => {
  for (const v of [undefined, "", "https://evil.example/project/0199a1b2", "http://claude.ai/project/0199a1b2", "https://claude.ai/chat/0199a1b2-c3d4", "https://claude.ai/project/x?y=1"]) {
    assert.equal(claudeChatBase(v), CLAUDE_NEW_CHAT, String(v));
  }
});
