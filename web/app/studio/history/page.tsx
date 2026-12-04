import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Problem } from "@/components/bits.tsx";
import { hasValidStudioSession, STUDIO_COOKIE } from "@/lib/auth.ts";
import { loadMonthSpend, loadSavedFlyers } from "@/lib/data.ts";
import { formatSast } from "@/lib/dates.ts";
import { designDocument, DIRECTIONS, PHOTO_PLACEHOLDER, SIZES, type SizeKey } from "@/lib/flyerDesign.ts";

export const metadata = { title: "Saved flyers · Tula Insights" };

const usd = (n: number) => `$${n.toFixed(2)}`;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function Thumb({ html, size }: { html: string; size: SizeKey }) {
  const { w, h } = SIZES[size];
  const width = 160;
  const scale = width / w;
  return (
    <div className="flyer-preview" style={{ width, height: h * scale }}>
      <iframe
        title="Saved flyer"
        sandbox=""
        loading="lazy"
        srcDoc={designDocument(html, PHOTO_PLACEHOLDER)}
        width={w}
        height={h}
        style={{ transform: `scale(${scale})`, transformOrigin: "0 0", border: 0, display: "block" }}
      />
    </div>
  );
}

export default async function HistoryPage() {
  const password = process.env.STUDIO_PASSWORD;
  if (!password || !hasValidStudioSession((await cookies()).get(STUDIO_COOKIE)?.value, password)) redirect("/studio");

  const [flyers, spend] = await Promise.all([loadSavedFlyers(), loadMonthSpend()]);
  const [year, month] = spend.month.split("-").map(Number);
  const share = Math.min(100, (spend.total / spend.cap) * 100);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Saved flyers</h1>
          <p className="muted">Every flyer downloaded from the Studio, newest first. Photos are not stored: add the photo again when you reopen one.</p>
        </div>
        <Link href="/studio" className="small">Back to the Studio</Link>
      </div>

      <div className="card">
        <h2>Claude spend, {MONTHS[month - 1]} {year}</h2>
        <div className="spend-bar" aria-hidden="true"><span style={{ width: `${share}%` }} className={share >= 90 ? "high" : undefined} /></div>
        <p>
          About <strong>{usd(spend.total)}</strong> of the <strong>{usd(spend.cap)}</strong> monthly cap:
          {" "}Flyer Studio {usd(spend.studio)}, daily pipeline {usd(spend.pipeline)}.
        </p>
        <p className="muted small">
          Estimates from token counts, shared by the pipeline and the Studio. When the cap is reached the Studio stops
          calling Claude and the pipeline skips its paid steps until the 1st. Check exact figures in the Claude Console.
          {!spend.complete && " Part of the sheet could not be read, so this may be low."}
        </p>
      </div>

      {flyers.error && <Problem message={flyers.error} />}
      {!flyers.error && flyers.items.length === 0 && (
        <div className="card empty"><p>No flyers saved yet. A flyer is saved here when you download it.</p></div>
      )}
      <div className="history-list">
        {flyers.items.slice(0, 40).map((f) => {
          const size = (f.size in SIZES ? f.size : "portrait") as SizeKey;
          const canReopen = !!(f.content && f.html && f.insight_id);
          return (
            <div key={f.flyer_id} className="card history-item">
              {f.html ? <Thumb html={f.html} size={size} /> : <div className="design-placeholder small">No preview</div>}
              <div className="history-body">
                <h3>{f.headline || "Untitled flyer"}</h3>
                {f.question && <p className="muted small">From: {f.question}</p>}
                {f.caption && (
                  <p className="small">Caption: {f.caption.length > 160 ? `${f.caption.slice(0, 160).trim()}…` : f.caption}</p>
                )}
                <p className="small">
                  {SIZES[size].label}
                  {f.direction in DIRECTIONS ? ` · ${DIRECTIONS[f.direction as keyof typeof DIRECTIONS].label}` : ""}
                  {f.revisions ? ` · ${f.revisions} change${f.revisions === 1 ? "" : "s"}` : ""}
                  {` · about ${usd(f.cost_usd)}`}
                </p>
                <p className="muted small">Saved {formatSast(f.saved_at)}</p>
                {canReopen && (
                  <Link className="button-link" href={`/studio?insight=${encodeURIComponent(f.insight_id)}&flyer=${encodeURIComponent(f.flyer_id)}`}>
                    Reopen
                  </Link>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
