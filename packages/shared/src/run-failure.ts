/** Why a run failed, as far as its error tells: each kind needs something else done about it. */
export const RUN_FAILURE_KINDS = [
  /** The plan or balance is used up; another agent can go on. */
  "quota",
  /** The user has to sign in or fix a key. */
  "credential",
  /** Network trouble or an overloaded service; trying again helps. */
  "transient",
  /** Something refused access. */
  "permission",
  /** The work itself did not succeed. */
  "task",
] as const;

export type RunFailureKind = (typeof RUN_FAILURE_KINDS)[number];

const PATTERNS: readonly [RunFailureKind, RegExp][] = [
  [
    "quota",
    /usage.?limit|insufficient.?quota|quota|out of (?:extra )?(?:credits?|usage)|credit balance|billing|hit your (?:\w+ )?limit|spending limit|\b402\b/i,
  ],
  [
    "credential",
    /\b401\b|unauthori[sz]ed|invalid.{0,12}api.?key|(?:no|missing).{0,12}api.?key|not (?:logged|signed) in|log ?in again|sign in again|authentication|token.{0,20}(?:expired|revoked)|\/login/i,
  ],
  [
    "transient",
    /\b(?:408|429|500|502|503|504|529)\b|rate.?limit|too many requests|overloaded|timed?.?out|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|ECONNRESET|ECONNABORTED|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|fetch failed|socket hang up|network ?error|connection (?:error|lost|closed|reset)|stream disconnected|service unavailable|bad gateway/i,
  ],
  ["permission", /\b403\b|forbidden|EACCES|EPERM|permission denied/i],
];

export function runFailureKind(error: string | null | undefined) {
  const text = error ?? "";
  // The whole run's own time limit is not a network timeout: trying again would take as long.
  if (/^Run timed out after/i.test(text)) return "task";
  return PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] ?? "task";
}
