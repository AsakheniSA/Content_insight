/**
 * Renders a flyer design to a PNG with headless Chrome, exactly as a browser draws it.
 * Used for Claude's self-review (and, next, for downloads). Server-side only.
 *
 * On Vercel (and other serverless hosts) it uses @sparticuz/chromium; locally it uses
 * the Chrome named by CHROMIUM_PATH. If no Chrome can start, rendering fails with a
 * plain error and the Studio carries on without the review step.
 */

import { designDocument, SIZES, type SizeKey } from "./flyerDesign.ts";

export class RenderError extends Error {}

async function launch() {
  const puppeteer = (await import("puppeteer-core")).default;
  const local = process.env.CHROMIUM_PATH;
  if (local) {
    return puppeteer.launch({ executablePath: local, headless: true, args: ["--no-sandbox"] });
  }
  const chromium = (await import("@sparticuz/chromium")).default;
  return puppeteer.launch({
    executablePath: await chromium.executablePath(),
    headless: true,
    args: chromium.args,
  });
}

/** Vercel caps a function's response at about 4.5 MB; leave room. */
export const MAX_DOWNLOAD_BYTES = 4_000_000;

export type DownloadFormat = "png" | "pdf";

export interface Rendered {
  data: Buffer;
  mime: string;
  ext: string;
}

export function renderFlyerPng(html: string, photoDataUrl: string, size: SizeKey): Promise<Buffer> {
  return renderFlyer(html, photoDataUrl, size, "png").then((r) => r.data);
}

/**
 * Render for download. PNG by default; if a photo-heavy PNG would be too large to send,
 * a high-quality JPEG instead. PDF is one page at the flyer's exact size.
 */
export async function renderFlyer(html: string, photoDataUrl: string, size: SizeKey, format: DownloadFormat): Promise<Rendered> {
  const { w, h } = SIZES[size];
  let browser: Awaited<ReturnType<typeof launch>> | null = null;
  try {
    browser = await launch();
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    await page.setContent(designDocument(html, photoDataUrl), { waitUntil: "load", timeout: 20_000 });
    // Wait for the web fonts (Poppins), but never longer than a few seconds.
    await page.evaluate(() => Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 5000))]));
    if (format === "pdf") {
      const pdf = await page.pdf({ width: `${w}px`, height: `${h}px`, printBackground: true, pageRanges: "1" });
      return { data: Buffer.from(pdf), mime: "application/pdf", ext: "pdf" };
    }
    const clip = { x: 0, y: 0, width: w, height: h };
    const png = Buffer.from(await page.screenshot({ type: "png", clip }));
    if (png.length <= MAX_DOWNLOAD_BYTES) return { data: png, mime: "image/png", ext: "png" };
    const jpeg = Buffer.from(await page.screenshot({ type: "jpeg", quality: 92, clip }));
    return { data: jpeg, mime: "image/jpeg", ext: "jpg" };
  } catch (error) {
    const name = error instanceof Error ? error.message.split("\n")[0].slice(0, 160) : "unknown";
    throw new RenderError(`The flyer could not be rendered: ${name}`);
  } finally {
    await browser?.close().catch(() => undefined);
  }
}
