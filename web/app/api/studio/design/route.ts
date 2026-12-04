import { designDeps } from "@/lib/studioDeps.ts";
import { handleDesign } from "@/lib/studioDesignApi.ts";

// Designing one flyer takes Claude a while.
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleDesign(request, designDeps());
}
