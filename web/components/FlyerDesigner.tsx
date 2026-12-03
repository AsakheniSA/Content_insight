"use client";

import { useState } from "react";
import type { FlyerContent } from "@/lib/flyer.ts";
import { designDocument, DIRECTIONS, type DirectionKey, SIZES, type SizeKey } from "@/lib/flyerDesign.ts";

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

interface ReviewState {
  status: "idle" | "loading" | "done";
  html?: string;
  problems?: string[];
  changed?: boolean;
  reviewed?: boolean;
  note?: string;
}

const MAX_SIDE = 1600;
const ORDER = Object.keys(DIRECTIONS) as DirectionKey[];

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

function Preview({ html, photo, size, maxWidth }: { html: string; photo: PhotoState; size: SizeKey; maxWidth: number }) {
  const { w, h } = SIZES[size];
  const scale = maxWidth / w;
  return (
    <div className="flyer-preview" style={{ width: w * scale, height: h * scale }}>
      <iframe
        title="Flyer design preview"
        sandbox=""
        srcDoc={designDocument(html, photo.dataUrl)}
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

export function FlyerDesigner({ content }: { content: FlyerContent }) {
  const [photo, setPhoto] = useState<PhotoState | null>(null);
  const [photoError, setPhotoError] = useState("");
  const [size, setSize] = useState<SizeKey>("portrait");
  const [designs, setDesigns] = useState<Record<DirectionKey, DesignState>>(
    () => Object.fromEntries(ORDER.map((d) => [d, { status: "idle" }])) as Record<DirectionKey, DesignState>,
  );
  const [chosen, setChosen] = useState<DirectionKey | null>(null);
  const [review, setReview] = useState<ReviewState>({ status: "idle" });

  const busy = ORDER.some((d) => designs[d].status === "loading") || review.status === "loading";

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setPhotoError("");
    try {
      setPhoto(await preparePhoto(file));
      setChosen(null);
      setReview({ status: "idle" });
      setDesigns(Object.fromEntries(ORDER.map((d) => [d, { status: "idle" }])) as Record<DirectionKey, DesignState>);
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : "That photo could not be used.");
    }
  }

  async function designAll() {
    if (!photo) return;
    setChosen(null);
    setReview({ status: "idle" });
    await Promise.all(ORDER.map(designOne));
  }

  async function designOne(direction: DirectionKey) {
    if (!photo) return;
    setDesigns((all) => ({ ...all, [direction]: { status: "loading" } }));
    try {
      const data = await post("/api/studio/design", { content, size, direction, photo: { media_type: photo.media_type, data: photo.data } });
      setDesigns((all) => ({ ...all, [direction]: { status: "done", html: data.html } }));
    } catch (err) {
      setDesigns((all) => ({ ...all, [direction]: { status: "error", error: err instanceof Error ? err.message : "Failed." } }));
    }
  }

  async function choose(direction: DirectionKey) {
    const html = designs[direction].html;
    if (!photo || !html) return;
    setChosen(direction);
    setReview({ status: "loading" });
    try {
      const data = await post("/api/studio/review", { content, size, html, photo: { media_type: photo.media_type, data: photo.data } });
      setReview({ status: "done", ...data });
    } catch (err) {
      setReview({ status: "done", html, reviewed: false, problems: [], note: err instanceof Error ? err.message : "The check failed." });
    }
  }

  return (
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
          <select id="flyer-size" value={size} onChange={(e) => setSize(e.target.value as SizeKey)} disabled={busy}>
            {(Object.keys(SIZES) as SizeKey[]).map((k) => <option key={k} value={k}>{SIZES[k].label}</option>)}
          </select>
        </div>
      </div>

      {photo && (
        <div className="photo-row">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo.dataUrl} alt="Your chosen photo" className="photo-thumb" />
          <div className="small">
            <div>{photo.name}</div>
            <div className="muted">{photo.width} × {photo.height} px</div>
            {photo.width < SIZES[size].w && <div className="warn-text">This photo is smaller than the flyer, so it may look soft. A larger copy will look sharper.</div>}
          </div>
        </div>
      )}

      <div className="studio-actions">
        <button type="button" onClick={designAll} disabled={!photo || busy}>
          {ORDER.some((d) => designs[d].status === "loading") ? "Designing three options…" : ORDER.some((d) => designs[d].status === "done") ? "Design again" : "Design my flyer"}
        </button>
      </div>
      <p className="muted small">Claude designs three different directions. Each takes up to a minute.</p>

      {photo && ORDER.some((d) => designs[d].status !== "idle") && (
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
                    <button type="button" className="secondary" onClick={() => designOne(direction)} disabled={busy}>Try this one again</button>
                  </>
                )}
                {d.status === "done" && d.html && (
                  <>
                    <Preview html={d.html} photo={photo} size={size} maxWidth={300} />
                    <button type="button" onClick={() => choose(direction)} disabled={busy}>
                      {chosen === direction ? "Chosen" : "Use this design"}
                    </button>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {photo && chosen && review.status !== "idle" && (
        <div className="final-design">
          <h2>Your flyer</h2>
          {review.status === "loading" ? (
            <p className="muted">Claude is checking the finished flyer and fixing anything that needs it…</p>
          ) : (
            <>
              {review.reviewed ? (
                <div className="review-note">
                  {review.changed
                    ? <p><strong>Checked and improved.</strong> Claude fixed: {(review.problems ?? []).join("; ") || "small details"}.</p>
                    : <p><strong>Checked.</strong> Claude found nothing that needed fixing.</p>}
                </div>
              ) : (
                <p className="muted small">Not checked automatically this time{review.note ? ` (${review.note})` : ""}. Look it over before using it.</p>
              )}
              {review.html && <Preview html={review.html} photo={photo} size={size} maxWidth={540} />}
              <p className="muted small">Downloads (PNG and PDF), changes in plain words and saved history arrive in the next part.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
