import { reviewFlyer } from "@/lib/flyerDesignGenerate.ts";
import { renderFlyerPng } from "@/lib/flyerRender.ts";
import { handleReview } from "@/lib/studioDesignApi.ts";

// Rendering in headless Chrome, then Claude's check.
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleReview(request, {
    studioPassword: process.env.STUDIO_PASSWORD,
    design: async () => { throw new Error("not used here"); },
    render: renderFlyerPng,
    review: (args) => reviewFlyer(args),
  });
}
