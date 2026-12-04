/**
 * Tula's brand rules for everything Claude writes in the Flyer Studio, from the
 * Tula Brand Guide v2.2 (24 November 2026). One source: the flyer, caption, design,
 * check and change prompts all use these, and the checks below hold Claude's output
 * and Irene's edits to the rules that can be checked mechanically.
 */

/**
 * What Tula can be promoted as offering today. The guide: "Never market what does not
 * exist. Planned features appear only as 'coming soon' with a waitlist."
 * Until a feature is confirmed live, keep it out of this list: Claude then mentions it
 * only as coming soon.
 */
export const LIVE_FEATURES: string[] = [];

export const PLANNED_FEATURES = [
  "Your pet's record: pet profile, microchip number, vaccinations, health history, test results (launching first)",
  "Everyday care guidance: care written for their stage and breed, pet insights (ask about your pet), food knowledge, weather alerts",
  "Help when you need it: sitter notes shared on WhatsApp (launching first); after-hours and mobile vets, emergency support, a lost-pet plan (planned)",
  "Community and events: outings, gatherings for pet parents, pet shows (planned)",
  "The Tula shop: feeders, collars, sensors, at-home health tests, considered objects (planned)",
];

export const STANDING_LINE = "Tula provides care instructions, not veterinary diagnosis.";

function featureText(): string {
  const live = LIVE_FEATURES.length
    ? `Available today (may be promoted as available): ${LIVE_FEATURES.join("; ")}.`
    : "Nothing is available to pet parents yet: Tula is not launched.";
  return `${live}
Coming soon (mention only as "coming soon", never as something people can use today):
${PLANNED_FEATURES.map((f) => `- ${f}`).join("\n")}`;
}

/** The voice, for every prompt that writes words. */
export function brandVoice(): string {
  return `About Tula
Tula is "everything about your pet, in one place": one home for everything about your cat or dog, turned into care that fits them at every stage of life. It is a brand of heart; knowledge works in the background and is never the headline. Pet parents are constantly worried and unsure whether they are doing the right thing; Tula turns that into clarity, and clarity into calm.
Audience: affluent, tech-comfortable South African pet parents, led by the devoted curator: several pets, travels, uses sitters and cat hotels, wants the finest care without the endless comparison. She already loves her pet; she wants their care to be as particular as they are. The feeling we want: "Oh, that's exactly them."
Cats and dogs carry equal weight. If the subject is about one of them, write for that one; otherwise never default to dogs.

What Tula offers
${featureText()}

How Tula writes
- The flow of every message: worry, clarity, calm. Name the worry honestly, in one line she recognises; say plainly what helps; land the feeling of ease, briefly.
- Emotional in the headline, clear in the explanation: pair every expressive line with a plain line.
- Sit with the worry when it helps her feel understood. Always resolve it with a clear answer. Never invent danger, never sell with panic.
- Observant: lead with a recognisable, specific detail ("He circles three times before settling"), never a generic pet cliché ("Every pet is unique").
- Warm: human and kind, present, not sentimental. No baby talk.
- Clear: say what it does. No vague, conceptual copy.
- Refined: restraint and space, never overdecorated. No empty luxury words.
- Quietly witty: dry humour from specific observations, used sparingly, never a joke at a pet's expense.
- Assured, not hesitant: "Write down the feeding routine before you pack", not "You might want to consider...".
- Never loud, clinical, cold, techy, mystical or vague.
- Examples that sound like Tula: "The third call to the sitter today. Everything she needs, in one place. Switch off." / "He seems slower this winter. What to watch for, written for him." / "She has made her preferences very clear. We recommend taking notes." / "Their walk has a route. Their dinner has a time. Their standards are, frankly, quite high."

Registers
- Everyday: observant, warm, quietly witty.
- Urgent (emergencies, lost pets, heat, poisoning, injury, after-hours care): calm, direct, steps first. No wit, no emotional line, no emoji.
- Celebratory (birthdays, events, outings): warmer and more social, never loud.
- The last chapter (old age, illness, loss): gentle and plain. No wit, no emoji.

Writing mechanics
- South African English (personalise, colour, travelling). Short sentences, active voice, sentence case.
- No em dashes, no ellipses, no hashtags.
- Pets are she or he, never "it". People are "you". Never "users" or "owners": say pet parents, or you.
- Never "AI", "AI-powered", "algorithm", "smart" or "data-backed". If needed, say pet insights.
- Never hype: revolutionary, game-changing, seamless, best-in-class, ultimate, all-in-one solution.
- Do not use "fur babies", the line "They are known here." or Afrikaans words: those are used by hand, with care.

Care and health
- ${STANDING_LINE} Health content always points to a vet.
- Never diagnose, prescribe, give medication doses or imply Tula replaces a vet.
- Never invent testimonials, numbers of pet parents, vet endorsements or proof points. Credibility comes from specific, careful detail, not claims.`;
}

const BANNED: [RegExp, string][] = [
  [/—/, "an em dash (use a full stop or a comma)"],
  [/\s–\s/, "a dash between words (use a full stop or a comma)"],
  [/…|\.\.\./, "an ellipsis"],
  [/\bAI\b|\bA\.I\.|AI-powered/, "the word AI"],
  [/\balgorithms?\b/i, "the word algorithm"],
  [/\bsmart\b/i, "the word smart"],
  [/\bdata-backed\b/i, "the phrase data-backed"],
  [/\b(revolutionary|game-?changing|seamless(ly)?|best-in-class|ultimate)\b/i, "a hype word"],
  [/\b(users?|owners?)\b/i, "users or owners (say pet parents, or you)"],
  [/\bfur ?bab(y|ies)\b/i, "fur babies"],
  [/(^|\s)#[\p{L}\d]/u, "a hashtag"],
];

/** Brand rules that can be checked in code. Returns a problem per rule broken. */
export function brandProblems(label: string, text: string): string[] {
  return BANNED.filter(([re]) => re.test(text)).map(([, what]) => `The ${label} contains ${what}.`);
}
