"use client";

import { useState } from "react";
import { type BriefInput, claudeBrief, claudeUrl } from "@/lib/claudeLink.ts";

/**
 * Opens a new Claude chat with the insight's brief filled in. The brief is also copied,
 * so it can be pasted if Claude opens without it (for example, when not signed in yet).
 */
export function OpenInClaude({ insight, base }: { insight: BriefInput; base?: string }) {
  const [copied, setCopied] = useState(false);
  if (!insight.insight_id) return null;
  const brief = claudeBrief(insight);

  function copy() {
    navigator.clipboard?.writeText(brief).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 6000);
      },
      () => {},
    );
  }

  return (
    <>
      <a
        href={claudeUrl(brief, base)}
        target="_blank"
        rel="noopener noreferrer"
        className="open-claude"
        onClick={copy}
        title="Opens a new Claude chat with this insight's brief. The brief is copied too."
      >
        Open in Claude
      </a>
      {copied && <span className="muted small copied-note" role="status">Brief copied. Paste it if the chat opens empty.</span>}
    </>
  );
}
