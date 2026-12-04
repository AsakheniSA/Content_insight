import Link from "next/link";
import { cookies } from "next/headers";
import { Category, Chip, Problem } from "@/components/bits.tsx";
import { FlyerEditor, type ReopenFlyer } from "@/components/FlyerEditor.tsx";
import { hasValidStudioSession, STUDIO_COOKIE } from "@/lib/auth.ts";
import { loadInsights, loadSavedFlyers } from "@/lib/data.ts";
import { DIRECTIONS, type DirectionKey, SIZES, type SizeKey } from "@/lib/flyerDesign.ts";
import { label } from "@/lib/model.ts";
import { studioLogin } from "./actions.ts";

export const metadata = { title: "Flyer Studio · Tula Insights" };

export default async function StudioPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;
  const insightId = typeof params.insight === "string" ? params.insight : "";
  const flyerParam = typeof params.flyer === "string" ? params.flyer : "";
  const password = process.env.STUDIO_PASSWORD;
  const here = insightId
    ? `/studio?insight=${encodeURIComponent(insightId)}${flyerParam ? `&flyer=${encodeURIComponent(flyerParam)}` : ""}`
    : "/studio";

  if (!password) {
    return (
      <>
        <h1>Flyer Studio</h1>
        <div className="card empty">
          <p>The Flyer Studio is switched off.</p>
          <p className="muted">
            It spends Claude credit, so it needs its own password. Add STUDIO_PASSWORD and ANTHROPIC_API_KEY in
            the host&apos;s environment settings and redeploy.
          </p>
        </div>
      </>
    );
  }

  const signedIn = hasValidStudioSession((await cookies()).get(STUDIO_COOKIE)?.value, password);
  if (!signedIn) {
    return (
      <div className="login">
        <form action={studioLogin} className="card login-card">
          <h1>Flyer Studio</h1>
          <p className="muted">Enter the Studio password to turn insights into flyers.</p>
          <input type="hidden" name="next" value={here} />
          <label htmlFor="studio-password">Password</label>
          <input id="studio-password" name="password" type="password" autoComplete="current-password" required autoFocus />
          {params.studio_error === "1" && <p className="error-text">That password is not right.</p>}
          <button type="submit">Open the Studio</button>
        </form>
      </div>
    );
  }

  const data = await loadInsights();
  const insights = data.items.filter((i) => i.insight_id && i.canonical_question && i.status === "active");
  const chosen = insights.find((i) => i.insight_id === insightId);

  // Reopening a saved flyer from the history.
  let reopen: ReopenFlyer | null = null;
  let reopenError = "";
  if (chosen && flyerParam) {
    const saved = (await loadSavedFlyers()).items.find((f) => f.flyer_id === flyerParam && f.insight_id === chosen.insight_id);
    if (saved?.content && saved.html && saved.size in SIZES) {
      reopen = {
        flyerId: saved.flyer_id,
        content: saved.content,
        caption: saved.caption,
        html: saved.html,
        size: saved.size as SizeKey,
        direction: saved.direction in DIRECTIONS ? (saved.direction as DirectionKey) : null,
      };
    } else {
      reopenError = "That saved flyer could not be reopened (it may be too large to have been stored). Start a new one below.";
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Flyer Studio</h1>
          <p className="muted">Insight → flyer text → your photo → the finished flyer.</p>
        </div>
        <Link href="/studio/history" className="small">Saved flyers and spend</Link>
      </div>
      {data.error && <Problem message={data.error} />}

      {chosen ? (
        <>
          <div className="card studio-insight">
            <span className="muted small">Insight</span>
            <h2>{chosen.canonical_question}</h2>
            <div className="meta">
              <Category id={chosen.category} />
              {chosen.tags.map((t) => <Chip key={t}>{t}</Chip>)}
              <span className="muted small">{chosen.item_count} mention{chosen.item_count === 1 ? "" : "s"} · {chosen.sources.map(label).join(", ")}</span>
            </div>
            <Link href="/studio" className="small">Choose a different insight</Link>
          </div>
          {reopenError && <p className="error-text">{reopenError}</p>}
          <FlyerEditor key={reopen?.flyerId ?? "draft"} insightId={chosen.insight_id} reopen={reopen} />
        </>
      ) : (
        <div className="card">
          {insightId && <p className="error-text">That insight was not found. Pick one below.</p>}
          <h2>Pick an insight</h2>
          <p className="muted small">Or use the Make flyer button on the Today, Insights and Reddit pages.</p>
          <ol className="pick-list">
            {[...insights].sort((a, b) => (b.total_score ?? -1) - (a.total_score ?? -1)).slice(0, 25).map((i) => (
              <li key={i.insight_id}>
                <Link href={`/studio?insight=${encodeURIComponent(i.insight_id)}`}>{i.canonical_question}</Link>
                <span className="muted small"> · {label(i.category)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}
