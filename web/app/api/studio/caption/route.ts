import { handleCaption } from "@/lib/studioApi.ts";
import { captionDeps } from "@/lib/studioDeps.ts";

// Claude writes and checks the caption.
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleCaption(request, captionDeps());
}
