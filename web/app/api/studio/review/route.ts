import { designDeps } from "@/lib/studioDeps.ts";
import { handleReview } from "@/lib/studioDesignApi.ts";

// Rendering, then Claude's check.
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleReview(request, designDeps());
}
