/** The real dependencies of the Studio routes, in one place. Server-side only. */

import { generateCaption } from "./caption.ts";
import { generateFlyerContent } from "./flyerGenerate.ts";
import { designFlyer, reviewFlyer, reviseFlyer } from "./flyerDesignGenerate.ts";
import { renderFlyer } from "./flyerRender.ts";
import { readTab } from "./sheets.ts";
import type { CaptionDeps, StudioDeps } from "./studioApi.ts";
import { insightForFlyer } from "./studioApi.ts";
import { monthSpend } from "./studioBudget.ts";
import type { DesignDeps } from "./studioDesignApi.ts";
import { logStudio } from "./studioLog.ts";

export function contentDeps(): StudioDeps {
  return {
    studioPassword: process.env.STUDIO_PASSWORD,
    readTab,
    generate: (insight, meter) => generateFlyerContent(insight, undefined, meter),
    log: logStudio,
    spend: () => monthSpend(readTab),
  };
}

export function captionDeps(): CaptionDeps {
  return {
    studioPassword: process.env.STUDIO_PASSWORD,
    readTab,
    caption: (args, meter) => generateCaption(args, undefined, meter),
    log: logStudio,
    spend: () => monthSpend(readTab),
  };
}

export function designDeps(): DesignDeps {
  return {
    studioPassword: process.env.STUDIO_PASSWORD,
    design: (args, meter) => designFlyer(args, undefined, meter),
    render: renderFlyer,
    review: (args, meter) => reviewFlyer(args, undefined, meter),
    revise: (args, meter) => reviseFlyer(args, undefined, meter),
    log: logStudio,
    spend: () => monthSpend(readTab),
    question: async (id) => (await insightForFlyer(id, readTab))?.question ?? "",
  };
}
