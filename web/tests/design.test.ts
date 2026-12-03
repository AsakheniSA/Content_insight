import assert from "node:assert/strict";
import { test } from "node:test";
import { STUDIO_COOKIE, studioSessionValue } from "../lib/auth.ts";
import type { FlyerContent } from "../lib/flyer.ts";
import { checkDesign, DESIGN_CSP, designDocument, PHOTO, sanitizeDesignHtml } from "../lib/flyerDesign.ts";
import { designFlyer, reviewFlyer } from "../lib/flyerDesignGenerate.ts";
import { type DesignDeps, handleDesign, handleReview, MAX_PHOTO_BASE64 } from "../lib/studioDesignApi.ts";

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
<body><div class="root"><header>Tula</header><h1>${content.headline}</h1><p>${content.subheading}</p>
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

function deps(over: Partial<DesignDeps> = {}): DesignDeps {
  return {
    studioPassword: "studio-pw",
    design: async () => flyerHtml(),
    render: async () => Buffer.from("png"),
    review: async ({ html }) => ({ html, problems: [], changed: false }),
    ...over,
  };
}
const body = (over: Record<string, unknown> = {}) => ({ content: CONTENT, size: "portrait", direction: "full_bleed", photo: PHOTO_OK, ...over });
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
  assert.equal(noChrome.reviewed, false);
  assert.ok(noChrome.html.includes(CONTENT.headline));
  const noClaude = await (await handleReview(req(body({ html: flyerHtml() })), deps({ review: async () => { throw new Error("down"); } }))).json();
  assert.equal(noClaude.reviewed, false);
  assert.equal((await handleReview(req(body({ html: "" })), deps())).status, 400);
  const scrubbed = await (await handleReview(req(body({ html: flyerHtml(CONTENT, "<script>x()</script>") })), deps())).json();
  assert.ok(!scrubbed.html.includes("<script"), "unsafe HTML is stripped before anything else");
});
