import { designDeps } from "@/lib/studioDeps.ts";
import { handleRevise } from "@/lib/studioDesignApi.ts";

// One change, made and checked by Claude.
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleRevise(request, designDeps());
}
