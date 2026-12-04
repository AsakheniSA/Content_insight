import assert from "node:assert/strict";
import { test } from "node:test";
import { STUDIO_COOKIE, studioSessionValue } from "../lib/auth.ts";
import type { FlyerContent } from "../lib/flyer.ts";
import {
  checkDesign, DESIGN_CSP, DESIGN_SYSTEM_PROMPT, designDocument, LOGO_DARK, LOGO_LIGHT, PHOTO, REVIEW_SYSTEM_PROMPT, REVISE_SYSTEM_PROMPT, sanitizeDesignHtml,
} from "../lib/flyerDesign.ts";
import { LOGO_DARK_PNG, LOGO_LIGHT_PNG } from "../lib/logo.ts";
import { designFlyer, reviewFlyer, reviseFlyer } from "../lib/flyerDesignGenerate.ts";
import type { StudioEvent } from "../lib/studioLog.ts";
import { type DesignDeps, handleDesign, handleDownload, handleReview, handleRevise, MAX_PHOTO_BASE64 } from "../lib/studioDesignApi.ts";

const CONTENT: FlyerContent = {
  headline: "Choose a carrier your cat feels safe in",
  subheading: "The right carrier makes every trip calmer, from the vet to a new home.",
  points: [
    "Sturdy, with secure latches; hard-sided ones are easiest to clean",
    "Room to stand up, turn around and lie down",
    "Good airflow on more than one side",
  ],
  tip: "Leave it out at home so it feels familiar.",
  call_to_action: "Plan your cat's next trip with Tula",
  small_print: "Flying? Check your airline's carrier rules before you book.",
  alternative_headlines: [],
};

function flyerHtml(content = CONTENT, extra = ""): string {
  return `<!doctype html><html><head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins"><style>
.root{position:relative;width:1080px;height:1350px;overflow:hidden;background:url('${PHOTO}') center/cover}</style></head>
<body><div class="root"><header><img src="${LOGO_DARK}" alt="Tula" style="width:220px"></header><h1>${content.headline}</h1><p>${content.subheading}</p>
<ul>${content.points.map((p) => `<li>${p}</li>`).join("")}</ul><p>${content.tip}</p>
<strong>${content.call_to_action.replace("'", "&rsquo;")}</strong><small>${content.small_print}</small>${extra}</div></body></html>`;
}

const PHOTO_OK = { media_type: "image/jpeg" as const, data: "AAAA" };
const DATA_URL = "data:image/jpeg;base64,AAAA";

// --- the safety rules on what Claude returns ------------------------------------------

test("the sanitiser removes scripts, handlers, outside files and links", () => {
  const dirty = flyerHtml(CONTENT, `
    <script>alert(1)</script><img src="https://evil.example/x.png"><img src="${PHOTO}" onerror="steal()">
    <iframe src="https://evil.example"></iframe><a href="https://evil.example">go</a>
    <svg><image href="https://evil.example/t.png"/><use href="https://evil.example/s.svg#a"/><use href="#ok"/></svg>
    <link rel="stylesheet" href="https://evil.example/s.css"><meta http-equiv="refresh" content="0;url=https://evil.example">
    <div style="background:url(https://evil.example/b.png)">x</div><style>@import url("https://evil.example/i.css");</style>`);
  const clean = sanitizeDesignHtml(dirty);
  assert.ok(!/evil\.example/.test(clean), clean);
  assert.ok(!/<script|onerror|<iframe|<a\b|http-equiv/i.test(clean));
  assert.ok(clean.includes(`<img src="${PHOTO}"`), "the photo placeholder survives");
  assert.ok(clean.includes('href="#ok"'), "same-page SVG references survive");
  assert.ok(clean.includes("fonts.googleapis.com"), "the Poppins stylesheet survives");
});

test("a good design passes the checks; dropped text, no photo or wrong size fail", () => {
  assert.deepEqual(checkDesign(flyerHtml(), CONTENT, "portrait"), []);
  const missing = checkDesign(flyerHtml({ ...CONTENT, tip: "Something else entirely." }), CONTENT, "portrait");
  assert.ok(missing.some((p) => p.includes("tip")));
  assert.ok(checkDesign(flyerHtml().replaceAll(PHOTO, "none"), CONTENT, "portrait").some((p) => p.includes("photo")));
  assert.ok(checkDesign(flyerHtml(), CONTENT, "square").some((p) => p.includes("1080px tall")));
  assert.deepEqual(checkDesign("", CONTENT, "portrait"), ["The design came back empty."]);
});

test("the logo is the official image, exactly once, and is filled in for previews and renders", () => {
  const noLogo = flyerHtml().replace(/<img src="\{\{LOGO_DARK\}\}"[^>]*>/, "<span>tula</span>");
  assert.ok(checkDesign(noLogo, CONTENT, "portrait").some((p) => p.includes("logo is missing")));
  const twice = flyerHtml(CONTENT, `<img src="${LOGO_LIGHT}" alt="Tula">`);
  assert.ok(checkDesign(twice, CONTENT, "portrait").some((p) => p.includes("more than once")));
  assert.ok(sanitizeDesignHtml(twice).includes(LOGO_LIGHT), "logo placeholders survive the sanitiser");
  const doc = designDocument(flyerHtml(), DATA_URL);
  assert.ok(doc.includes(LOGO_DARK_PNG) && !doc.includes(LOGO_DARK));
  assert.match(LOGO_LIGHT_PNG, /^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
  for (const rule of [/#F7F0E4/, /#D65F3C/, /Cormorant Garamond/, /never typed/, /never wallpaper/]) {
    assert.match(DESIGN_SYSTEM_PROMPT, rule);
    assert.match(REVIEW_SYSTEM_PROMPT, rule);
    assert.match(REVISE_SYSTEM_PROMPT, rule);
  }
  assert.ok(!/#270B51|#763CB0/i.test(DESIGN_SYSTEM_PROMPT), "the old purple palette is gone");
});

test("the preview document carries the photo and a locked-down policy in <head>, not <header>", () => {
  const doc = designDocument(flyerHtml(), DATA_URL);
  assert.ok(doc.includes(DATA_URL) && !doc.includes(PHOTO));
  const head = doc.slice(0, doc.indexOf("</head>"));
  assert.ok(head.includes(DESIGN_CSP));
  assert.ok(!designDocument(flyerHtml(), "https://evil.example/p.jpg").includes("evil.example"), "only data URLs go in");
  const noHead = designDocument("<header>Tula</header><div>x</div>", DATA_URL);
  assert.ok(noHead.startsWith("<!doctype html><html><head><meta"), noHead.slice(0, 80));
});

// --- the Claude calls -----------------------------------------------------------------

function fakeClient(replies: unknown[]) {
  const seen: Record<string, unknown>[] = [];
  return {
    seen,
    client: {
      beta: {
        messages: {
          create: async (params: Record<string, unknown>) => {
            seen.push(params);
            const next = replies.shift();
            if (next instanceof Error) throw next;
            return next;
          },
        },
      },
    },
  };
}
const reply = (obj: unknown, stop = "end_turn") => ({ stop_reason: stop, content: [{ type: "text", text: JSON.stringify(obj) }] });

test("a design is asked of Opus with the photo, the text and structured output", async () => {
  const fake = fakeClient([reply({ photo_notes: "cat on the left", html: flyerHtml() })]);
  const html = await designFlyer({ content: CONTENT, size: "portrait", direction: "split", photo: PHOTO_OK }, fake.client);
  assert.ok(html.includes(CONTENT.headline));
  const params = fake.seen[0];
  assert.equal(params.model, "claude-opus-5-5");
  assert.deepEqual(params.betas, ["server-side-fallback-2026-07-01"]);
  const content = (params.messages as { content: { type: string; text?: string }[] }[])[0].content;
  assert.equal(content[0].type, "image");
  assert.ok(content[1].text?.includes("1080") && content[1].text?.includes(CONTENT.headline));
});

test("a design that drops approved text is retried once, then refused", async () => {
  const bad = { photo_notes: "", html: flyerHtml({ ...CONTENT, headline: "A different headline" }) };
  const fixed = fakeClient([reply(bad), reply({ photo_notes: "", html: flyerHtml() })]);
  await designFlyer({ content: CONTENT, size: "portrait", direction: "framed", photo: PHOTO_OK }, fixed.client);
  const retryText = (fixed.seen[1].messages as { content: { text?: string }[] }[])[0].content[1].text ?? "";
  assert.ok(retryText.includes("headline is missing"));
  await assert.rejects(
    designFlyer({ content: CONTENT, size: "portrait", direction: "framed", photo: PHOTO_OK }, fakeClient([reply(bad), reply(bad)]).client),
    /after a retry/,
  );
});

test("the review keeps a fix only when it still passes every rule", async () => {
  const png = Buffer.from("png");
  const better = flyerHtml(CONTENT, "<span>more contrast</span>");
  const good = await reviewFlyer({ html: flyerHtml(), content: CONTENT, size: "portrait", photo: PHOTO_OK, renderedPng: png },
    fakeClient([reply({ problems: ["Low contrast on the tip"], changed: true, html: better })]).client);
  assert.equal(good.changed, true);
  assert.ok(good.html.includes("more contrast"));

  const broken = await reviewFlyer({ html: flyerHtml(), content: CONTENT, size: "portrait", photo: PHOTO_OK, renderedPng: png },
    fakeClient([reply({ problems: ["x"], changed: true, html: "<div>oops</div>" })]).client);
  assert.equal(broken.changed, false);
  assert.equal(broken.html, flyerHtml());
});

// --- the routes -----------------------------------------------------------------------

let logged: StudioEvent[] = [];
const SPEND = { month: "2026-12", pipeline: 3, studio: 1, total: 4, cap: 25, complete: true };
function deps(over: Partial<DesignDeps> = {}): DesignDeps {
  logged = [];
  return {
    studioPassword: "studio-pw",
    design: async (_a, meter) => { meter.usd += 0.15; meter.calls += 1; return flyerHtml(); },
    render: async (_h, _p, _s, format) => ({ data: Buffer.from(format), mime: format === "pdf" ? "application/pdf" : "image/png", ext: format }),
    review: async ({ html }, meter) => { meter.usd += 0.1; meter.calls += 1; return { html, problems: [], changed: false }; },
    revise: async ({ html }, meter) => { meter.usd += 0.08; meter.calls += 1; return { done: true, message: "Made the headline bigger.", html: html.replace("<h1>", "<h1 style=\"font-size:80px\">") }; },
    log: async (event) => { logged.push(event); return true; },
    spend: async () => SPEND,
    question: async () => "What kind of carrier is best for a cat?",
    ...over,
  };
}
const body = (over: Record<string, unknown> = {}) => ({
  content: CONTENT, size: "portrait", direction: "full_bleed", photo: PHOTO_OK, flyerId: "flyer-0001-abcd", insightId: "ins1", ...over,
});
const req = (b: unknown, cookie = `${STUDIO_COOKIE}=${studioSessionValue("studio-pw")}`) =>
  new Request("https://x/api/studio/design", { method: "POST", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(b) });

test("the design route needs the Studio switched on and signed in", async () => {
  assert.equal((await handleDesign(req(body()), deps({ studioPassword: undefined }))).status, 503);
  assert.equal((await handleDesign(req(body(), ""), deps())).status, 401);
  assert.equal((await handleDesign(req(body(), `${STUDIO_COOKIE}=${studioSessionValue("other")}`), deps())).status, 401);
});

test("the design route checks the text, size, direction and photo", async () => {
  const res = await handleDesign(req(body()), deps());
  assert.equal(res.status, 200);
  assert.equal((await res.json()).direction, "full_bleed");
  assert.equal((await handleDesign(req(body({ content: { ...CONTENT, tip: "Book 30 days ahead!" } })), deps())).status, 400);
  assert.equal((await handleDesign(req(body({ size: "billboard" })), deps())).status, 400);
  assert.equal((await handleDesign(req(body({ direction: "collage" })), deps())).status, 400);
  assert.equal((await handleDesign(req(body({ photo: { media_type: "image/gif", data: "AAAA" } })), deps())).status, 400);
  assert.equal((await handleDesign(req(body({ photo: { media_type: "image/jpeg", data: "not base64!" } })), deps())).status, 400);
  assert.equal((await handleDesign(req(body({ photo: { media_type: "image/jpeg", data: "A".repeat(MAX_PHOTO_BASE64 + 4) } })), deps())).status, 400);
  const failed = await handleDesign(req(body()), deps({ design: async () => { throw new Error("Claude declined this request."); } }));
  assert.equal(failed.status, 502);
  assert.match((await failed.json()).error, /declined/);
});

test("the review route still returns the design when rendering or the check fails", async () => {
  const ok = await (await handleReview(req(body({ html: flyerHtml() })), deps())).json();
  assert.equal(ok.reviewed, true);
  const noChrome = await (await handleReview(req(body({ html: flyerHtml() })), deps({ render: async () => { throw new Error("no chrome"); } }))).json();
  assert.equal(logged.length, 0, "nothing billed, nothing logged");
  assert.equal(noChrome.reviewed, false);
  assert.ok(noChrome.html.includes(CONTENT.headline));
  const noClaude = await (await handleReview(req(body({ html: flyerHtml() })), deps({ review: async () => { throw new Error("down"); } }))).json();
  assert.equal(noClaude.reviewed, false);
  assert.equal((await handleReview(req(body({ html: "" })), deps())).status, 400);
  const scrubbed = await (await handleReview(req(body({ html: flyerHtml(CONTENT, "<script>x()</script>") })), deps())).json();
  assert.ok(!scrubbed.html.includes("<script"), "unsafe HTML is stripped before anything else");
});

test("design and review costs are logged against the flyer, and returned", async () => {
  const res = await (await handleDesign(req(body()), deps())).json();
  assert.equal(res.cost_usd, 0.15);
  assert.equal(logged[0].action, "design");
  assert.equal(logged[0].direction, "full_bleed");
  assert.equal(logged[0].flyer_id, "flyer-0001-abcd");
  const review = await (await handleReview(req(body({ html: flyerHtml() })), deps())).json();
  assert.equal(review.cost_usd, 0.1);
  assert.equal(logged[0].action, "review");
});

test("every Claude route refuses once the month's budget is spent, without calling Claude", async () => {
  let called = 0;
  const over = deps({
    spend: async () => ({ ...SPEND, pipeline: 24.5, studio: 0.5, total: 25 }),
    design: async () => { called++; return flyerHtml(); },
    revise: async () => { called++; return { done: true, message: "", html: flyerHtml() }; },
  });
  assert.equal((await handleDesign(req(body()), over)).status, 429);
  assert.equal((await handleRevise(req(body({ html: flyerHtml(), instruction: "Bigger headline" })), over)).status, 429);
  assert.equal((await handleReview(req(body({ html: flyerHtml() })), over)).status, 429);
  assert.equal(called, 0);
  assert.equal((await handleDownload(req(body({ html: flyerHtml(), format: "png" })), over)).status, 200, "downloads cost nothing and still work");
});

test("a flyer id is required on every design route", async () => {
  assert.equal((await handleDesign(req(body({ flyerId: "" })), deps())).status, 400);
  assert.equal((await handleDesign(req(body({ flyerId: "../../etc" })), deps())).status, 400);
});

test("the revise route checks the request and returns the new version", async () => {
  const ok = await (await handleRevise(req(body({ html: flyerHtml(), instruction: "Make the headline bigger" })), deps())).json();
  assert.equal(ok.done, true);
  assert.ok(ok.html.includes("font-size:80px"));
  assert.equal(logged[0].action, "revise");
  assert.equal(logged[0].note, "Make the headline bigger");
  assert.equal((await handleRevise(req(body({ html: flyerHtml(), instruction: "" })), deps())).status, 400);
  assert.equal((await handleRevise(req(body({ html: flyerHtml(), instruction: "x".repeat(401) })), deps())).status, 400);
  assert.equal((await handleRevise(req(body({ instruction: "Bigger" })), deps())).status, 400);
});

test("a revision that needs new words is declined politely; one that breaks the rules is retried", async () => {
  const declined = await reviseFlyer({ html: flyerHtml(), content: CONTENT, size: "portrait", photo: PHOTO_OK, instruction: "Change the headline to Hello" },
    fakeClient([reply({ can_do: false, message: "Change the words in step 1, the flyer text.", html: "" })]).client);
  assert.equal(declined.done, false);
  assert.equal(declined.html, flyerHtml());
  assert.match(declined.message, /step 1/);

  const fake = fakeClient([
    reply({ can_do: true, message: "Done", html: flyerHtml({ ...CONTENT, tip: "Changed tip." }) }),
    reply({ can_do: true, message: "Made the headline bigger.", html: flyerHtml(CONTENT, "<span>bigger</span>") }),
  ]);
  const fixed = await reviseFlyer({ html: flyerHtml(), content: CONTENT, size: "portrait", photo: PHOTO_OK, instruction: "Bigger <script>" }, fake.client);
  assert.equal(fixed.done, true);
  assert.ok(fixed.html.includes("bigger"));
  const firstText = (fake.seen[0].messages as { content: { text?: string }[] }[])[0].content[1].text ?? "";
  assert.ok(firstText.includes("<change_request>") && !firstText.includes("<script>"), "the request is fenced and cannot open tags");
  const retryText = (fake.seen[1].messages as { content: { text?: string }[] }[])[0].content[1].text ?? "";
  assert.ok(retryText.includes("tip is missing"));
});

test("downloads save the flyer first, then return the file", async () => {
  const res = await handleDownload(req(body({ html: flyerHtml(), format: "pdf", direction: "split" })), deps());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "application/pdf");
  assert.match(res.headers.get("Content-Disposition") ?? "", /filename="tula-choose-a-carrier-your-cat-feels-safe-in\.pdf"/);
  assert.equal(res.headers.get("X-Flyer-Saved"), "1");
  assert.equal(logged[0].action, "saved");
  assert.equal(logged[0].direction, "split");
  assert.equal(logged[0].question, "What kind of carrier is best for a cat?");
  assert.equal(logged[0].content?.headline, CONTENT.headline);
  assert.ok(logged[0].design_html?.includes(CONTENT.headline));

  const saveOnly = await (await handleDownload(req(body({ html: flyerHtml(), format: "none" })), deps())).json();
  assert.equal(saveOnly.saved, true);
  const noChrome = await handleDownload(req(body({ html: flyerHtml(), format: "png" })), deps({ render: async () => { throw new Error("no chrome"); } }));
  assert.equal(noChrome.status, 503);
  const msg = await noChrome.json();
  assert.match(msg.error, /Download HTML/);
  assert.equal(msg.saved, true, "still saved when rendering fails");
  assert.equal((await handleDownload(req(body({ html: flyerHtml(), format: "gif" })), deps())).status, 400);
});

test("a download saves the caption Irene edited, as plain text", async () => {
  await handleDownload(req(body({ html: flyerHtml(), format: "none", caption: "My caption\u0007 here\n\n#CatTravel" })), deps());
  assert.equal(logged[0].caption, "My caption here\n\n#CatTravel");
  await handleDownload(req(body({ html: flyerHtml(), format: "none" })), deps());
  assert.equal(logged[0].caption, undefined);
});
