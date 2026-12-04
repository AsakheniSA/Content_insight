"use client";

import { useEffect, useState } from "react";
import type { FlyerContent } from "@/lib/flyer.ts";
import {
  designDocument,
  DIRECTIONS,
  type DirectionKey,
  MAX_INSTRUCTION,
  PHOTO_PLACEHOLDER,
  SIZES,
  type SizeKey,
} from "@/lib/flyerDesign.ts";

interface PhotoState {
  dataUrl: string;
  media_type: "image/jpeg";
  data: string;
  width: number;
  height: number;
  name: string;
}

interface DesignState {
  status: "idle" | "loading" | "done" | "error";
  html?: string;
  error?: string;
}

interface Check {
  reviewed: boolean;
  changed?: boolean;
  problems?: string[];
  note?: string;
}

interface Version {
  html: string;
  label: string;
}

/** What survives a refresh (never the photo, which stays in this tab's memory only). */
interface SavedState {
  size: SizeKey;
  designs: Partial<Record<DirectionKey, string>>;
  chosen: DirectionKey | null;
  versions: Version[];
  current: number;
  check: Check | null;
  spent: number;
  caption?: string;
}

export interface ReopenedFlyer {
  html: string;
  size: SizeKey;
  direction: DirectionKey | null;
  caption?: string;
}

const MAX_SIDE = 1600;
const ORDER = Object.keys(DIRECTIONS) as DirectionKey[];
const IDLE = () => Object.fromEntries(ORDER.map((d) => [d, { status: "idle" }])) as Record<DirectionKey, DesignState>;
const EXAMPLES = [
  "Make the headline bigger",
  "Move the text away from the cat's face",
  "Use more cream and less purple",
  "Give the call to action more space",
];

const storageKey = (flyerId: string) => `tula-flyer-design:${flyerId}`;

/** Shrink the photo in the browser so uploads stay small; JPEG at good quality. */
function preparePhoto(file: File): Promise<PhotoState> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const width = Math.round(img.naturalWidth * scale);
      const height = Math.round(img.naturalHeight * scale);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return reject(new Error("This browser cannot prepare the photo."));
      ctx.drawImage(img, 0, 0, width, height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
      URL.revokeObjectURL(url);
      resolve({ dataUrl, media_type: "image/jpeg", data: dataUrl.split(",")[1], width, height, name: file.name });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That file could not be opened as a photo."));
    };
    img.src = url;
  });
}

function Preview({ html, photoUrl, size, maxWidth }: { html: string; photoUrl: string; size: SizeKey; maxWidth: number }) {
  const { w, h } = SIZES[size];
  const scale = maxWidth / w;
  return (
    <div className="flyer-preview" style={{ width: w * scale, height: h * scale }}>
      <iframe
        title="Flyer design preview"
        sandbox=""
        srcDoc={designDocument(html, photoUrl)}
        width={w}
        height={h}
        style={{ transform: `scale(${scale})`, transformOrigin: "0 0", border: 0, display: "block" }}
      />
    </div>
  );
}

async function post(path: string, body: unknown) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong. Try again.");
  return data;
}

function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "flyer";

export function FlyerDesigner({
  content, flyerId, insightId, startCost = 0, reopened = null, onNewFlyer,
}: {
  content: FlyerContent;
  flyerId: string;
  insightId: string;
  startCost?: number;
  reopened?: ReopenedFlyer | null;
  onNewFlyer: () => void;
}) {
  const [photo, setPhoto] = useState<PhotoState | null>(null);
  const [photoError, setPhotoError] = useState("");
  const [size, setSize] = useState<SizeKey>(reopened?.size ?? "portrait");
  const [designs, setDesigns] = useState<Record<DirectionKey, DesignState>>(IDLE);
  const [chosen, setChosen] = useState<DirectionKey | null>(reopened?.direction ?? null);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  const [versions, setVersions] = useState<Version[]>(reopened ? [{ html: reopened.html, label: "Saved design" }] : []);
  const [current, setCurrent] = useState(0);
  const [instruction, setInstruction] = useState("");
  const [revising, setRevising] = useState(false);
  const [reviseNote, setReviseNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [downloading, setDownloading] = useState<"" | "png" | "pdf" | "html">("");
  const [downloadNote, setDownloadNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [spent, setSpent] = useState(0);
  const [caption, setCaption] = useState(reopened?.caption ?? "");
  const [captioning, setCaptioning] = useState(false);
  const [captionNote, setCaptionNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [restored, setRestored] = useState(false);

  // Bring back this flyer's designs after a refresh (the photo has to be added again).
  useEffect(() => {
    if (reopened) {
      setRestored(true);
      return;
    }
    try {
      const raw = localStorage.getItem(storageKey(flyerId));
      if (raw) {
        const s = JSON.parse(raw) as SavedState;
        setSize(s.size in SIZES ? s.size : "portrait");
        setDesigns(() => {
          const all = IDLE();
          for (const d of ORDER) if (s.designs[d]) all[d] = { status: "done", html: s.designs[d] };
          return all;
        });
        setChosen(s.chosen);
        setVersions(s.versions ?? []);
        setCurrent(Math.min(s.current ?? 0, Math.max(0, (s.versions ?? []).length - 1)));
        setCheck(s.check);
        setSpent(s.spent ?? 0);
        setCaption(s.caption ?? "");
      }
    } catch {
      /* nothing saved */
    }
    setRestored(true);
  }, [flyerId, reopened]);

  useEffect(() => {
    if (!restored) return;
    const state: SavedState = {
      size,
      designs: Object.fromEntries(ORDER.filter((d) => designs[d].html).map((d) => [d, designs[d].html])),
      chosen,
      versions: versions.slice(-12),
      current: Math.min(current, 11),
      check,
      spent,
      caption,
    };
    try {
      localStorage.setItem(storageKey(flyerId), JSON.stringify(state));
    } catch {
      /* storage full or blocked: the designs just won't survive a refresh */
    }
  }, [restored, flyerId, size, designs, chosen, versions, current, check, spent, caption]);

  const designing = ORDER.some((d) => designs[d].status === "loading");
  const busy = designing || checking || revising || captioning || downloading !== "";
  const photoUrl = photo?.dataUrl ?? PHOTO_PLACEHOLDER;
  const finalHtml = versions[current]?.html ?? "";
  const photoBody = () => (photo ? { media_type: photo.media_type, data: photo.data } : null);
  const base = () => ({ content, size, flyerId, insightId, photo: photoBody() });
  const addCost = (data: { cost_usd?: unknown }) => {
    const n = Number(data?.cost_usd);
    if (Number.isFinite(n) && n > 0) setSpent((s) => s + n);
  };

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setPhotoError("");
    try {
      setPhoto(await preparePhoto(file));
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : "That photo could not be used.");
    }
  }

  async function designAll() {
    if (!photo) return;
    setChosen(null);
    setCheck(null);
    setVersions([]);
    setCurrent(0);
    await Promise.all(ORDER.map(designOne));
  }

  async function designOne(direction: DirectionKey) {
    if (!photo) return;
    setDesigns((all) => ({ ...all, [direction]: { status: "loading" } }));
    try {
      const data = await post("/api/studio/design", { ...base(), direction });
      addCost(data);
      setDesigns((all) => ({ ...all, [direction]: { status: "done", html: data.html } }));
    } catch (err) {
      setDesigns((all) => ({ ...all, [direction]: { status: "error", error: err instanceof Error ? err.message : "Failed." } }));
    }
  }

  async function choose(direction: DirectionKey) {
    const html = designs[direction].html;
    if (!photo || !html) return;
    setChosen(direction);
    setChecking(true);
    setCheck(null);
    setVersions([]);
    setReviseNote(null);
    setDownloadNote(null);
    try {
      const data = await post("/api/studio/review", { ...base(), html });
      addCost(data);
      setVersions([{ html: data.html, label: "Chosen design" }]);
      setCheck({ reviewed: !!data.reviewed, changed: data.changed, problems: data.problems, note: data.note });
    } catch (err) {
      setVersions([{ html, label: "Chosen design" }]);
      setCheck({ reviewed: false, note: err instanceof Error ? err.message : "The check failed." });
    } finally {
      setCurrent(0);
      setChecking(false);
    }
  }

  /** Claude's visual check on the current version (after changes, say). */
  async function recheck() {
    if (!photo || !finalHtml) return;
    setChecking(true);
    setReviseNote(null);
    try {
      const data = await post("/api/studio/review", { ...base(), html: finalHtml });
      addCost(data);
      if (data.reviewed && data.changed) {
        const next = [...versions.slice(0, current + 1), { html: data.html, label: "After Claude's check" }];
        setVersions(next);
        setCurrent(next.length - 1);
      }
      setCheck({ reviewed: !!data.reviewed, changed: data.changed, problems: data.problems, note: data.note });
    } catch (err) {
      setReviseNote({ ok: false, text: err instanceof Error ? err.message : "The check failed." });
    } finally {
      setChecking(false);
    }
  }

  async function revise(text = instruction) {
    const change = text.trim();
    if (!photo || !finalHtml || !change) return;
    setRevising(true);
    setReviseNote(null);
    try {
      const data = await post("/api/studio/revise", { ...base(), html: finalHtml, instruction: change });
      addCost(data);
      if (data.done) {
        const next = [...versions.slice(0, current + 1), { html: data.html, label: change }];
        setVersions(next);
        setCurrent(next.length - 1);
        setInstruction("");
      }
      setReviseNote({ ok: !!data.done, text: data.message });
    } catch (err) {
      setReviseNote({ ok: false, text: err instanceof Error ? err.message : "That change could not be made." });
    } finally {
      setRevising(false);
    }
  }

  async function writeCaption() {
    setCaptioning(true);
    setCaptionNote(null);
    try {
      const data = await post("/api/studio/caption", { content, flyerId, insightId });
      addCost(data);
      setCaption(String(data.caption ?? "").trim());
    } catch (err) {
      setCaptionNote({ ok: false, text: err instanceof Error ? err.message : "The caption could not be written." });
    } finally {
      setCaptioning(false);
    }
  }

  async function saveCaption() {
    if (!photo || !finalHtml || !caption) return;
    setCaptionNote(null);
    try {
      const data = await post("/api/studio/download", { ...base(), html: finalHtml, direction: chosen ?? "", caption, format: "none" });
      setCaptionNote(data.saved
        ? { ok: true, text: "Saved to the history with the flyer." }
        : { ok: false, text: "It could not be saved to the history this time. Copy it so it is not lost." });
    } catch (err) {
      setCaptionNote({ ok: false, text: err instanceof Error ? err.message : "It could not be saved." });
    }
  }

  async function copyCaption() {
    try {
      await navigator.clipboard.writeText(caption);
      setCaptionNote({ ok: true, text: "Caption copied. Paste it under the post." });
    } catch {
      setCaptionNote({ ok: false, text: "This browser would not copy it: select the text and copy it by hand." });
    }
  }

  async function download(format: "png" | "pdf") {
    if (!photo || !finalHtml) return;
    setDownloading(format);
    setDownloadNote(null);
    try {
      const res = await fetch("/api/studio/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...base(), html: finalHtml, direction: chosen ?? "", caption, format }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "The download failed.");
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `tula-${slug(content.headline)}.${format}`;
      saveFile(await res.blob(), name);
      const savedNote = res.headers.get("X-Flyer-Saved") === "1" ? " Saved to the history." : " It could not be saved to the history this time.";
      setDownloadNote({ ok: true, text: `Downloaded ${name}.${savedNote}` });
    } catch (err) {
      setDownloadNote({ ok: false, text: err instanceof Error ? err.message : "The download failed." });
    } finally {
      setDownloading("");
    }
  }

  async function downloadHtml() {
    if (!photo || !finalHtml) return;
    setDownloading("html");
    setDownloadNote(null);
    saveFile(new Blob([designDocument(finalHtml, photo.dataUrl)], { type: "text/html" }), `tula-${slug(content.headline)}.html`);
    let saved = false;
    try {
      saved = !!(await post("/api/studio/download", { ...base(), html: finalHtml, direction: chosen ?? "", caption, format: "none" })).saved;
    } catch {
      saved = false;
    }
    setDownloadNote({
      ok: true,
      text: `Downloaded the HTML file: open it in a browser to view it at full size, or print it to PDF.${saved ? " Saved to the history." : ""}`,
    });
    setDownloading("");
  }

  const totalCost = startCost + spent;
  const showFinish = versions.length > 0;

  return (
    <>
      <div className="card studio-step">
        <h2>2. Your photo and the design</h2>

        <div className="designer-controls">
          <div className="field">
            <label htmlFor="flyer-photo">Photo</label>
            <input id="flyer-photo" type="file" accept="image/jpeg,image/png,image/webp" onChange={onFile} disabled={busy} />
            <span className="muted small">Use a photo you have the rights to. Larger is better: at least 1080 pixels wide.</span>
            {photoError && <span className="error-text">{photoError}</span>}
          </div>
          <div className="field">
            <label htmlFor="flyer-size">Size</label>
            <select id="flyer-size" value={size} onChange={(e) => setSize(e.target.value as SizeKey)} disabled={busy || versions.length > 0}>
              {(Object.keys(SIZES) as SizeKey[]).map((k) => <option key={k} value={k}>{SIZES[k].label}</option>)}
            </select>
            {versions.length > 0 && <span className="muted small">To change the size, design again.</span>}
          </div>
        </div>

        {photo ? (
          <div className="photo-row">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.dataUrl} alt="Your chosen photo" className="photo-thumb" />
            <div className="small">
              <div>{photo.name}</div>
              <div className="muted">{photo.width} × {photo.height} px</div>
              {photo.width < SIZES[size].w && <div className="warn-text">This photo is smaller than the flyer, so it may look soft. A larger copy will look sharper.</div>}
            </div>
          </div>
        ) : (versions.length > 0 || ORDER.some((d) => designs[d].html)) && (
          <p className="warn-text small">Add the photo again to see it in the designs and carry on. Photos are never stored, only kept while this page is open.</p>
        )}

        <div className="studio-actions">
          <button type="button" onClick={designAll} disabled={!photo || busy}>
            {designing ? "Designing three options…" : ORDER.some((d) => designs[d].status === "done") || versions.length ? "Design again" : "Design my flyer"}
          </button>
        </div>
        <p className="muted small">Claude designs three different directions. Each takes up to a minute.</p>

        {ORDER.some((d) => designs[d].status !== "idle") && (
          <div className="design-grid">
            {ORDER.map((direction) => {
              const d = designs[direction];
              return (
                <div key={direction} className={chosen === direction ? "design-option chosen" : "design-option"}>
                  <div className="design-option-head">
                    <strong>{DIRECTIONS[direction].label}</strong>
                  </div>
                  {d.status === "loading" && <div className="design-placeholder" style={{ aspectRatio: `${SIZES[size].w} / ${SIZES[size].h}` }}>Designing…</div>}
                  {d.status === "error" && (
                    <>
                      <p className="error-text small">{d.error}</p>
                      <button type="button" className="secondary" onClick={() => designOne(direction)} disabled={busy || !photo}>Try this one again</button>
                    </>
                  )}
                  {d.status === "done" && d.html && (
                    <>
                      <Preview html={d.html} photoUrl={photoUrl} size={size} maxWidth={300} />
                      <button type="button" onClick={() => choose(direction)} disabled={busy || !photo}>
                        {chosen === direction ? "Chosen" : "Use this design"}
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {checking && !showFinish && <p className="muted">Claude is checking the finished flyer and fixing anything that needs it…</p>}
      </div>

      {showFinish && (
        <div className="card studio-step">
          <h2>3. Finish your flyer</h2>
          {checking && <p className="muted">Claude is checking this version…</p>}

          <div className="finish">
            <div>
              <Preview html={finalHtml} photoUrl={photoUrl} size={size} maxWidth={420} />
              <div className="version-row small">
                <button type="button" className="secondary" onClick={() => setCurrent((c) => c - 1)} disabled={busy || current === 0}>Undo</button>
                <span className="muted">Version {current + 1} of {versions.length}: {versions[current]?.label}</span>
                <button type="button" className="secondary" onClick={() => setCurrent((c) => c + 1)} disabled={busy || current >= versions.length - 1}>Redo</button>
              </div>
            </div>

            <div className="finish-side">
              <div className="field">
                <label htmlFor="flyer-change">Change something, in your own words</label>
                <textarea
                  id="flyer-change"
                  rows={3}
                  maxLength={MAX_INSTRUCTION}
                  value={instruction}
                  placeholder="For example: make the headline bigger and move it to the top"
                  onChange={(e) => setInstruction(e.target.value)}
                  disabled={busy || !photo}
                />
                <span className="muted small">The words stay as approved. To change the words, edit the text in step 1 and design again.</span>
              </div>
              <div className="alt-headlines">
                {EXAMPLES.map((ex) => (
                  <button key={ex} type="button" className="chip-button" onClick={() => setInstruction(ex)} disabled={busy || !photo}>{ex}</button>
                ))}
              </div>
              <div className="studio-actions">
                <button type="button" onClick={() => revise()} disabled={busy || !photo || !instruction.trim()}>
                  {revising ? "Making the change…" : "Make this change"}
                </button>
              </div>
              {reviseNote && <p className={reviseNote.ok ? "good-text small" : "error-text small"} role="status">{reviseNote.text}</p>}
              {current > 0 && (
                <p className="small">
                  <button type="button" className="secondary" onClick={recheck} disabled={busy || !photo}>Check this version</button>
                  <span className="muted"> Claude looks at it as rendered and fixes anything cut off or hard to read.</span>
                </p>
              )}

              <h3>Download</h3>
              <div className="studio-actions">
                <button type="button" onClick={() => download("png")} disabled={busy || !photo}>{downloading === "png" ? "Preparing PNG…" : "Download PNG"}</button>
                <button type="button" onClick={() => download("pdf")} disabled={busy || !photo}>{downloading === "pdf" ? "Preparing PDF…" : "Download PDF"}</button>
                <button type="button" className="secondary" onClick={downloadHtml} disabled={busy || !photo}>Download HTML</button>
              </div>
              {downloadNote && <p className={downloadNote.ok ? "good-text small" : "error-text small"} role="status">{downloadNote.text}</p>}
              <p className="muted small">
                Every download also saves the flyer to the <a href="/studio/history">history</a>.
                {totalCost > 0 && <> Claude cost for this flyer so far: about {usd(totalCost)} (estimate).</>}
              </p>
            </div>
          </div>
        </div>
      )}

      {showFinish && (
        <div className="card studio-step">
          <h2>4. Caption for the post</h2>
          {caption ? (
            <div className="field">
              <label htmlFor="flyer-caption" className="muted small">The caption to paste under the post (edit it freely)</label>
              <textarea id="flyer-caption" rows={10} maxLength={2200} value={caption} onChange={(e) => setCaption(e.target.value)} disabled={captioning} />
              <span className="muted small">{caption.length}/2200</span>
            </div>
          ) : (
            <p className="muted small">Claude writes a caption to go under the post, from the approved text, in Tula's voice: a plain line, one useful detail and a soft close. No hashtags, and at most two emoji from Tula's set. Same accuracy rules as the flyer.</p>
          )}
          <div className="studio-actions">
            <button type="button" className={caption ? "secondary" : undefined} onClick={writeCaption} disabled={busy}>
              {captioning ? "Writing the caption…" : caption ? "Write another caption" : "Write a caption"}
            </button>
            {caption && <button type="button" onClick={copyCaption} disabled={captioning}>Copy caption</button>}
            {caption && <button type="button" className="secondary" onClick={saveCaption} disabled={busy || !photo}>Save caption to the history</button>}
          </div>
          {captionNote && <p className={captionNote.ok ? "good-text small" : "error-text small"} role="status">{captionNote.text}</p>}
          <div className="studio-actions next-flyer">
            <button type="button" className="secondary" onClick={onNewFlyer} disabled={busy}>Start another flyer for this insight</button>
          </div>
        </div>
      )}
    </>
  );
}
