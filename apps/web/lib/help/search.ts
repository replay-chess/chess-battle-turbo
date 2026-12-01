// Help-center search and deep links (phase-11 plan S8), pure and client-safe: the search island imports this, never
// content/help.ts (which reads the billing and game constants on the server).
//
// Search: the query and every answer are normalised (lower case, accents and curly quotes folded, punctuation as
// spaces); an answer matches when its question + answer text contains every token (AND). Deep links: `#<topic>`
// selects a topic; `#a-<answer>` and `#<answer>` (e.g. `#fair-use`, linked from pricing) open that answer.

export type SearchableAnswer = { id: string; topic: string; q: string; a: string };

export function normaliseHelpText(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[’‘`]/g, "'")
    .toLowerCase()
    .replace(/[^a-z0-9'+$.]+/g, " ")
    .trim();
}

export function helpTokens(q: string): string[] {
  return normaliseHelpText(q).split(" ").filter(Boolean);
}

/** Answers whose question + answer contain every token of `q`, in content order. An empty query matches nothing. */
export function searchHelp<T extends Pick<SearchableAnswer, "q" | "a">>(answers: readonly T[], q: string): T[] {
  const tokens = helpTokens(q);
  if (tokens.length === 0) return [];
  return answers.filter((x) => {
    const hay = normaliseHelpText(`${x.q} ${x.a}`);
    return tokens.every((t) => hay.includes(t));
  });
}

/** What a URL hash opens: a topic, or an answer in its topic; null for anything else. */
export function resolveHelpHash(
  hash: string,
  topicIds: readonly string[],
  answers: readonly Pick<SearchableAnswer, "id" | "topic">[],
): { topic: string; answer: string | null } | null {
  let h: string;
  try {
    h = decodeURIComponent(hash.replace(/^#/, "")).trim().toLowerCase();
  } catch {
    return null;
  }
  if (!h) return null;
  if (topicIds.includes(h)) return { topic: h, answer: null };
  const id = h.startsWith("a-") ? h.slice(2) : h;
  const ans = answers.find((a) => a.id === id);
  return ans ? { topic: ans.topic, answer: ans.id } : null;
}
