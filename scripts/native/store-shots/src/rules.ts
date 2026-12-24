// Words that must not be in a picture. RAW rules read the app's own screen, ADDED rules read what this tool writes on it.

export interface Rule { why: string; test: RegExp }

export const RAW_FAIL: Rule[] = [
  { why: "the screen is not built", test: /not (built|in the app) yet|coming soon|\bbeta\b/i },
  { why: "a test user", test: /(^|[^a-z0-9])e2e([^a-z0-9]|$)|test\s?pool|test ?user|clerk_test|example\.com/i },
  { why: "debug text", test: /\bfixture|\bdebug\b|localhost|\bstaging\b|lorem ipsum|placeholder|\bTODO\b|\bundefined\b|\bnull\b|\bNaN\b|Optional\(|\{\{|\}\}|%@|%\d?\$?[sd]\b/i },
  { why: "a route or web address", test: /^\/(home|play|train|review|learn|game|openings|legends|settings)\b|https?:|\bwww\.|vercel\.app|sslip\.io/i },
  { why: "another chess site", test: /chess\s?\.\s?com|\blichess\b|chess24|\bstockfish\b/i },
  // the recogniser reads the "~" of "~8 min" as a dollar sign, so an amount of minutes is no price
  { why: "a price", test: /[$€£₹]\s?\d+(?:[.,]\d\d)?(?!\d|\s*min)|\d\s?(USD|EUR|GBP|INR)\b/ },
  { why: "a living player's name", test: /\b(carlsen|kasparov|karpov|anand|nakamura|caruana|gukesh|praggnanandhaa|firouzja|nepomniachtchi|polgar|topalov|kramnik|giri|aronian|ding liren|hou yifan|niemann)\b/i },
  { why: "an error message", test: /something went wrong|try again later|you are offline|no connection|couldn.t load/i },
];

/** Often right in the app ("best was Qc1"), so a person has to look. */
export const RAW_LOOK: Rule[] = [
  { why: "a word the stores do not want on a picture; fine if it is about a chess move", test: /\b(free|best|new|sale|top|#1)\b/i },
  { why: "a date or season that ages", test: /\b(christmas|new year|midwinter|halloween)\b/i },
];

export const ADDED_FAIL: Rule[] = [
  { why: "price, rank, award or a call to act", test: /\b(free|best|new|sale|top|award|winner|rated|#1|discount|download|install|million)\b|[$€£₹%!★]/i },
  { why: "a store or a maker of phones", test: /app store|google|play store|iphone|ipad|android|apple/i },
];

/** What must be on the raw shot, so that two files cannot be mixed up, and high enough that the picture shows it. */
export const EXPECT: Record<number, { what: string; text: RegExp; times: number }> = {
  1: { what: "the review", text: /accuracy|review/i, times: 1 },
  2: { what: "the key moment", text: /moment|better|you played/i, times: 1 },
  3: { what: "the coach", text: /coach|ask/i, times: 1 },
  4: { what: "the Mistake Bank", text: /mistake bank/i, times: 1 },
  5: { what: "the Weakness Profile", text: /weakness|pattern/i, times: 1 },
  6: { what: "the greeting or the plan", text: /good (morning|afternoon|evening)|plan/i, times: 1 },
  // the slashed zero of the clock's typeface is sometimes read as a letter
  7: { what: "both clocks", text: /(?<![\d:])\d{1,2}:[\dOØø]{2}(?!\d)/, times: 2 },
  8: { what: "the opening", text: /opening|defen[cs]e|game/i, times: 1 },
};
