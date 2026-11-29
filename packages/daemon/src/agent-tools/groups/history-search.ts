import type { HandoffItem } from "@cocurdex/shared";

export const HISTORY_SEARCH_LIMITS = {
  defaultLimit: 10,
  maxLimit: 20,
  maxQueryChars: 500,
  snippetChars: 300,
} as const;

export interface HistorySearchInput {
  query: string;
  beforePosition?: number;
  limit?: number;
}

/** Lowercased terms; a quoted part stays one phrase. */
export function historySearchTerms(query: string) {
  const bounded = query.slice(0, HISTORY_SEARCH_LIMITS.maxQueryChars);
  const terms: string[] = [];
  for (const match of bounded.matchAll(/"([^"]+)"|(\S+)/g)) {
    const term = (match[1] ?? match[2] ?? "").trim().toLowerCase();
    if (term) terms.push(term);
  }
  return terms;
}

function countOccurrences(text: string, term: string) {
  let count = 0;
  let from = text.indexOf(term);
  while (from !== -1) {
    count += 1;
    from = text.indexOf(term, from + term.length);
  }
  return count;
}

function snippet(text: string, lower: string, term: string) {
  const { snippetChars } = HISTORY_SEARCH_LIMITS;
  const at = Math.max(0, lower.indexOf(term));
  const start = Math.max(0, at - Math.floor(snippetChars / 3));
  const flat = text
    .slice(start, start + snippetChars)
    .replace(/\s+/g, " ")
    .trim();
  const prefix = start > 0 ? "…" : "";
  const suffix = start + snippetChars < text.length ? "…" : "";
  return `${prefix}${flat}${suffix}`;
}

/**
 * Items holding every term, best first: the most occurrences, then the newest. The position bound
 * applies before ranking and the limit, so a newer item never displaces an older match.
 */
export function searchSessionActivity(
  items: readonly HandoffItem[],
  input: HistorySearchInput,
) {
  const terms = historySearchTerms(input.query);
  if (terms.length === 0) return { hits: [], more: false };
  const before = input.beforePosition;
  const limit = Math.min(
    HISTORY_SEARCH_LIMITS.maxLimit,
    Math.max(1, Math.floor(input.limit ?? HISTORY_SEARCH_LIMITS.defaultLimit)),
  );
  const matches = [];
  for (const item of items) {
    const position = item.position ?? 0;
    if (before !== undefined && position >= before) continue;
    const lower = item.text.toLowerCase();
    const counts = terms.map((term) => countOccurrences(lower, term));
    if (counts.some((count) => count === 0)) continue;
    const score = counts.reduce((sum, count) => sum + count, 0);
    matches.push({ item, lower, position, score });
  }
  matches.sort((a, b) => b.score - a.score || b.position - a.position);
  const hits = matches.slice(0, limit).map(({ item, lower }) => ({
    itemId: item.id,
    position: item.position,
    role: item.role,
    kind: item.kind,
    snippet: snippet(item.text, lower, terms[0] as string),
  }));
  return { hits, more: matches.length > limit };
}
