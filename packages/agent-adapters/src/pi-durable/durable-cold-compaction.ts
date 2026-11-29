import type {
  Api,
  AssistantMessage,
  Model,
  Usage,
} from "@earendil-works/pi-ai";
import { getPromptCacheTtlMs } from "@earendil-works/pi-ai";
import {
  type ContextView,
  DEFAULT_COMPACTION_POLICY,
} from "@earendil-works/pi-durable";

/** Context size from which a conversation whose prompt cache went cold compacts first. */
export const COLD_COMPACT_TOKENS = 150_000;

/** The cold threshold: 150k, or the model's regular blocking cutoff when that is lower. */
export function coldThreshold(contextWindow: number, reserveTokens: number) {
  return Math.min(COLD_COMPACT_TOKENS, contextWindow - reserveTokens);
}

function contextTokens(usage: Usage) {
  return (
    usage.totalTokens ||
    usage.input + usage.output + usage.cacheRead + usage.cacheWrite
  );
}

/**
 * The newest answer after the context's head (a compaction or reset) with the context size it
 * reported; none right after a compaction, when there is nothing to compact again.
 */
export function lastAnswer(
  view: Pick<ContextView, "head" | "entries" | "contributions">,
) {
  const after = (view.head?.id as number | undefined) ?? -Infinity;
  for (let index = view.entries.length - 1; index >= 0; index--) {
    const entry = view.entries[index];
    if (!entry || (entry.id as number) <= after) return undefined;
    const message = view.contributions[index]?.findLast(
      (each): each is AssistantMessage =>
        each.role === "assistant" && contextTokens(each.usage) > 0,
    );
    if (message) return { message, tokens: contextTokens(message.usage) };
  }
  return undefined;
}

/**
 * Whether to compact before the next input. While the prompt cache is warm a turn reads the
 * context at about a tenth of the input price, and a summary costs the whole context at full
 * price, so compacting early costs more. Once the cache is gone the next turn rewrites it at full
 * price anyway: compacting first costs about the same and makes every later turn cheaper.
 */
export function coldCompactionDue(
  view: Pick<ContextView, "head" | "entries" | "contributions">,
  model: Model<Api>,
  now: number,
  reserveTokens = DEFAULT_COMPACTION_POLICY.reserveTokens,
) {
  const answer = lastAnswer(view);
  if (!answer) return false;
  const ttl = getPromptCacheTtlMs(model, undefined) ?? 0;
  if (answer.message.timestamp + ttl > now) return false;
  return answer.tokens >= coldThreshold(model.contextWindow, reserveTokens);
}
