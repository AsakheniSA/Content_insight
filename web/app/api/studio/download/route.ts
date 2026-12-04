import { designDeps } from "@/lib/studioDeps.ts";
import { handleDownload } from "@/lib/studioDesignApi.ts";

// Starting headless Chrome and rendering takes a few seconds.
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleDownload(request, designDeps());
}
