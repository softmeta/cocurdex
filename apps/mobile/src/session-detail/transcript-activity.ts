import {
  type ActivityDisplayMode,
  DEFAULT_ACTIVITY_DISPLAY,
  summarizeToolActions,
  type ToolActionSummary,
} from "@cocurdex/client-runtime";
import type { AgentToolCallRecord } from "@cocurdex/shared";
import type { TranscriptItem } from "./transcript";

type UserItem = Extract<TranscriptItem, { kind: "user" }>;
type AssistantItem = Extract<TranscriptItem, { kind: "assistant" }>;
type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;
export type ActivityChild = AssistantItem | ToolItem;

export type LivePhase = "working" | "thinking" | "responding";

export interface TurnEnd {
  durationMs: number | null;
  stopped: boolean;
}

export type CondensedItem =
  | (UserItem & { separatorTime?: number })
  | (AssistantItem & {
      turnEnd: boolean;
      turn?: TurnEnd;
      separatorTime?: number;
    })
  | ToolItem
  | {
      kind: "activity";
      id: string;
      items: ActivityChild[];
      summary: ToolActionSummary;
      replies: number;
      running?: boolean;
      phase?: LivePhase;
      startedAt?: number;
    };

export interface LiveRun {
  running: boolean;
  phase: LivePhase;
  startedAt?: number;
}

type Turn = { prompt: UserItem | null; items: ActivityChild[] };

function splitTurns(items: readonly TranscriptItem[]) {
  const turns: Turn[] = [];
  let current: Turn = { prompt: null, items: [] };
  for (const item of items) {
    if (item.kind === "user") {
      if (current.prompt || current.items.length > 0) turns.push(current);
      current = { prompt: item, items: [] };
    } else if (item.kind === "assistant" && item.source) {
      if (current.prompt || current.items.length > 0) turns.push(current);
      turns.push({ prompt: null, items: [item] });
      current = { prompt: null, items: [] };
    } else {
      current.items.push(item);
    }
  }
  if (current.prompt || current.items.length > 0) turns.push(current);
  return turns;
}

function moveTrailingWorkBeforeAnswer(
  items: ActivityChild[],
  answerId: string | null,
) {
  const answerIndex = items.findIndex((item) => item.id === answerId);
  if (answerIndex < 0) return items;
  const trailing = items.slice(answerIndex + 1);
  const isFoldable = (item: ActivityChild) =>
    item.kind === "tool" && item.status === "completed";
  const folded = trailing.filter(isFoldable);
  if (folded.length === 0) return items;
  return [
    ...items.slice(0, answerIndex),
    ...folded,
    items[answerIndex],
    ...trailing.filter((item) => !isFoldable(item)),
  ];
}

function activity(
  run: ActivityChild[],
  records: ReadonlyMap<string, AgentToolCallRecord>,
): CondensedItem[] {
  const [first] = run;
  if (!first) return [];
  if (run.length === 1 && first.kind === "tool") return [first];
  const calls = run.flatMap((item) => {
    const call = item.kind === "tool" ? records.get(item.id) : undefined;
    return call ? [call] : [];
  });
  return [
    {
      kind: "activity",
      id: `activity:${first.id}`,
      items: run,
      summary: summarizeToolActions(calls),
      replies: run.filter((item) => item.kind === "assistant").length,
    },
  ];
}

function liveActivity(
  turn: Turn,
  live: LiveRun,
  tools: ToolItem[],
  records: ReadonlyMap<string, AgentToolCallRecord>,
): CondensedItem {
  const calls = tools.flatMap((item) => {
    const call = records.get(item.id);
    return call ? [call] : [];
  });
  return {
    kind: "activity",
    id: `activity:${turn.prompt?.id ?? "active"}`,
    items: tools,
    summary: summarizeToolActions(calls),
    replies: 0,
    running: true,
    phase: live.phase,
    ...(live.startedAt === undefined ? {} : { startedAt: live.startedAt }),
  };
}

function liveTurn(
  turn: Turn,
  live: LiveRun,
  mode: ActivityDisplayMode,
  records: ReadonlyMap<string, AgentToolCallRecord>,
): CondensedItem[] {
  const prompt = turn.prompt ? [turn.prompt] : [];
  const replies = turn.items.flatMap((item) =>
    item.kind === "assistant" ? [{ ...item, turnEnd: false }] : [],
  );
  if (mode === "expanded") {
    const steps = turn.items.map((item) =>
      item.kind === "assistant" ? { ...item, turnEnd: false } : item,
    );
    return [...prompt, ...steps, liveActivity(turn, live, [], records)];
  }
  const tools =
    mode === "hidden"
      ? []
      : turn.items.filter((item): item is ToolItem => item.kind === "tool");
  return [...prompt, liveActivity(turn, live, tools, records), ...replies];
}

function settledTurn(
  turn: Turn,
  mode: ActivityDisplayMode,
  records: ReadonlyMap<string, AgentToolCallRecord>,
): CondensedItem[] {
  const answerId =
    turn.items.findLast((item) => item.kind === "assistant")?.id ?? null;
  const ordered = moveTrailingWorkBeforeAnswer(turn.items, answerId);
  const result: CondensedItem[] = turn.prompt ? [turn.prompt] : [];
  const withTurnEnd = (item: ActivityChild): CondensedItem =>
    item.kind === "assistant"
      ? { ...item, turnEnd: item.id === answerId }
      : item;
  if (mode === "hidden") {
    const answer = ordered.find((item) => item.id === answerId);
    return answer ? [...result, withTurnEnd(answer)] : result;
  }
  if (mode === "expanded") {
    return [...result, ...ordered.map(withTurnEnd)];
  }
  const isProcess = (item: ActivityChild) =>
    item.kind === "tool" || item.id !== answerId;
  let run: ActivityChild[] = [];
  for (const item of ordered) {
    if (isProcess(item)) {
      run.push(item);
      continue;
    }
    result.push(...activity(run, records));
    run = [];
    result.push(withTurnEnd(item));
  }
  result.push(...activity(run, records));
  return result;
}

export function condenseTranscript(
  items: readonly TranscriptItem[],
  toolCalls: readonly AgentToolCallRecord[],
  live?: LiveRun,
  mode: ActivityDisplayMode = DEFAULT_ACTIVITY_DISPLAY,
): CondensedItem[] {
  const records = new Map(toolCalls.map((call) => [call.id, call]));
  const turns = splitTurns(items);
  return turns.flatMap((turn, index) =>
    live?.running && index === turns.length - 1
      ? liveTurn(turn, live, mode, records)
      : settledTurn(turn, mode, records),
  );
}
