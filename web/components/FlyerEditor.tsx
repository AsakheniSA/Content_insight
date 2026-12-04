"use client";

import { useEffect, useState } from "react";
import { checkFlyerContent, type FlyerContent, LIMITS } from "@/lib/flyer.ts";
import { FlyerDesigner, type ReopenedFlyer } from "./FlyerDesigner.tsx";

type Stage = "empty" | "loading" | "editing" | "approved";

const EMPTY: FlyerContent = {
  headline: "",
  subheading: "",
  points: ["", "", ""],
  tip: "",
  call_to_action: "",
  small_print: "",
  alternative_headlines: [],
};

function storageKey(id: string) {
  return `tula-flyer-draft:${id}`;
}

function newFlyerId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export interface ReopenFlyer extends ReopenedFlyer {
  flyerId: string;
  content: FlyerContent;
}

function Field({
  id, label, value, max, onChange, multiline = false,
}: { id: string; label: string; value: string; max: number; onChange: (v: string) => void; multiline?: boolean }) {
  const over = value.length > max;
  return (
    <div className="field">
      <div className="field-head">
        <label htmlFor={id}>{label}</label>
        <span className={over ? "count over" : "count"}>{value.length}/{max}</span>
      </div>
      {multiline ? (
        <textarea id={id} rows={2} value={value} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input id={id} type="text" value={value} onChange={(e) => onChange(e.target.value)} />
      )}
    </div>
  );
}

export function FlyerEditor({ insightId, reopen = null }: { insightId: string; reopen?: ReopenFlyer | null }) {
  const [stage, setStage] = useState<Stage>(reopen ? "approved" : "empty");
  const [content, setContent] = useState<FlyerContent>(reopen?.content ?? EMPTY);
  const [flyerId, setFlyerId] = useState(reopen?.flyerId ?? "");
  const [textCost, setTextCost] = useState(0);
  const [error, setError] = useState("");

  // Keep a draft across refreshes, in this browser only. A reopened flyer starts from the history.
  useEffect(() => {
    if (reopen) return;
    try {
      const saved = localStorage.getItem(storageKey(insightId));
      if (saved) {
        const parsed = JSON.parse(saved) as { content: FlyerContent; stage: Stage; flyerId?: string; textCost?: number };
        setContent(parsed.content);
        setStage(parsed.stage === "approved" ? "approved" : "editing");
        setFlyerId(parsed.flyerId || newFlyerId());
        setTextCost(parsed.textCost ?? 0);
        return;
      }
    } catch {
      /* no saved draft */
    }
    setFlyerId(newFlyerId());
  }, [insightId, reopen]);

  useEffect(() => {
    if (reopen || (stage !== "editing" && stage !== "approved")) return;
    try {
      localStorage.setItem(storageKey(insightId), JSON.stringify({ content, stage, flyerId, textCost }));
    } catch {
      /* storage unavailable: the draft just won't survive a refresh */
    }
  }, [content, stage, insightId, flyerId, textCost, reopen]);

  function startAnother() {
    try {
      localStorage.removeItem(storageKey(insightId));
      if (flyerId) localStorage.removeItem(`tula-flyer-design:${flyerId}`);
    } catch {
      /* nothing to clear */
    }
    if (reopen) {
      window.location.href = `/studio?insight=${encodeURIComponent(insightId)}`;
      return;
    }
    setContent(EMPTY);
    setTextCost(0);
    setFlyerId(newFlyerId());
    setError("");
    setStage("empty");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function generate() {
    setStage("loading");
    setError("");
    try {
      const res = await fetch("/api/studio/content", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ insightId, flyerId }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "The flyer text could not be written.");
      setContent(body.content);
      if (Number.isFinite(Number(body.cost_usd))) setTextCost((c) => c + Number(body.cost_usd));
      setStage("editing");
    } catch (e) {
      setError(e instanceof Error ? e.message : "The flyer text could not be written.");
      setStage(content.headline ? "editing" : "empty");
    }
  }

  const set = (key: keyof FlyerContent) => (v: string) => setContent((c) => ({ ...c, [key]: v }));
  const setPoint = (i: number) => (v: string) =>
    setContent((c) => ({ ...c, points: c.points.map((p, j) => (j === i ? v : p)) }));
  const check = checkFlyerContent(content);

  if (stage === "empty" || stage === "loading") {
    return (
      <div className="card studio-step">
        <h2>1. Flyer text</h2>
        <p className="muted">Claude writes the text that goes on the flyer: headline, subheading, key points and call to action. You can edit every word before approving it.</p>
        {error && <p className="error-text" role="alert">{error}</p>}
        <button type="button" onClick={generate} disabled={stage === "loading" || !flyerId}>
          {stage === "loading" ? "Writing the flyer text…" : "Write the flyer text"}
        </button>
      </div>
    );
  }

  if (stage === "approved") {
    return (
      <>
      <div className="card studio-step">
        <h2>1. Flyer text <span className="chip chip-good">Approved</span></h2>
        <div className="approved">
          <p className="approved-headline">{content.headline}</p>
          <p>{content.subheading}</p>
          <ul>{content.points.map((p) => <li key={p}>{p}</li>)}</ul>
          <p><strong>Tip:</strong> {content.tip}</p>
          <p><strong>Call to action:</strong> {content.call_to_action}</p>
          <p className="muted small">{content.small_print}</p>
        </div>
        <div className="studio-actions">
          <button type="button" className="secondary" onClick={() => setStage("editing")}>Edit again</button>
        </div>
      </div>
      <FlyerDesigner
        key={flyerId}
        content={content}
        flyerId={flyerId}
        insightId={insightId}
        startCost={textCost}
        reopened={reopen ? { html: reopen.html, size: reopen.size, direction: reopen.direction, caption: reopen.caption } : null}
        onNewFlyer={startAnother}
      />
      </>
    );
  }

  return (
    <div className="card studio-step">
      <h2>1. Flyer text</h2>
      <p className="muted small">Edit anything, then approve. Written in Tula&apos;s voice: worry, clarity, calm. Flyers carry no numbers, web addresses, exclamation marks, em dashes or hashtags, so they stay accurate and on brand when shared.</p>
      {error && <p className="error-text" role="alert">{error}</p>}

      <Field id="f-headline" label="Headline: the line (up to 12 words)" value={content.headline} max={LIMITS.headline} onChange={set("headline")} />
      {content.alternative_headlines.length > 0 && (
        <div className="alt-headlines">
          <span className="muted small">Other headlines:</span>
          {content.alternative_headlines.map((h) => (
            <button key={h} type="button" className="chip-button" onClick={() => setContent((c) => ({
              ...c, headline: h, alternative_headlines: [c.headline, ...c.alternative_headlines.filter((x) => x !== h)],
            }))}>{h}</button>
          ))}
        </div>
      )}
      <Field id="f-sub" label="Subheading: the plain line" value={content.subheading} max={LIMITS.subheading} onChange={set("subheading")} multiline />

      <fieldset className="points">
        <legend>Key points ({LIMITS.minPoints}–{LIMITS.maxPoints})</legend>
        {content.points.map((p, i) => (
          <div key={i} className="point-row">
            <Field id={`f-point-${i}`} label={`Point ${i + 1}`} value={p} max={LIMITS.point} onChange={setPoint(i)} />
            {content.points.length > LIMITS.minPoints && (
              <button type="button" className="link-danger" aria-label={`Remove point ${i + 1}`}
                onClick={() => setContent((c) => ({ ...c, points: c.points.filter((_, j) => j !== i) }))}>Remove</button>
            )}
          </div>
        ))}
        {content.points.length < LIMITS.maxPoints && (
          <button type="button" className="secondary" onClick={() => setContent((c) => ({ ...c, points: [...c.points, ""] }))}>Add a point</button>
        )}
      </fieldset>

      <Field id="f-tip" label="Tip: the useful detail" value={content.tip} max={LIMITS.tip} onChange={set("tip")} />
      <Field id="f-cta" label="Call to action: the soft close" value={content.call_to_action} max={LIMITS.call_to_action} onChange={set("call_to_action")} />
      <Field id="f-small" label="Small print" value={content.small_print} max={LIMITS.small_print} onChange={set("small_print")} />

      {!check.ok && (
        <ul className="problems" aria-live="polite">{check.problems.map((p) => <li key={p}>{p}</li>)}</ul>
      )}
      <div className="studio-actions">
        <button type="button" disabled={!check.ok} onClick={() => check.ok && (setContent(check.content), setStage("approved"))}>
          Approve the text
        </button>
        <button type="button" className="secondary" onClick={generate}>Write it again</button>
      </div>
    </div>
  );
}
