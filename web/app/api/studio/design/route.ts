import { designFlyer } from "@/lib/flyerDesignGenerate.ts";
import { renderFlyerPng } from "@/lib/flyerRender.ts";
import { handleDesign } from "@/lib/studioDesignApi.ts";

// Designing one flyer takes Claude a while.
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleDesign(request, {
    studioPassword: process.env.STUDIO_PASSWORD,
    design: (args) => designFlyer(args),
    render: renderFlyerPng,
    review: async () => { throw new Error("not used here"); },
  });
}
