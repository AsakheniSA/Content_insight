import { contentDeps } from "@/lib/studioDeps.ts";
import { handleFlyerContent } from "@/lib/studioApi.ts";

// Claude can take a little while to write and check the text.
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleFlyerContent(request, contentDeps());
}
