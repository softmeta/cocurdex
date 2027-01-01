import type {
  ContextHandoffStrategy,
  ContextTransferKind,
} from "./context-transfer";
import type {
  AgentId,
  AgentToolCallRecord,
  MessageAttachment,
  MessageRecord,
} from "./contracts";

export type HandoffItemKind = "message" | "command" | "file_change" | "tool";

export interface HandoffItem {
  id: string;
  sessionId: string;
  position: number | null;
  role: "user" | "assistant";
  kind: HandoffItemKind;
  agent: AgentId | null;
  status?: AgentToolCallRecord["status"];
  /** Posted by a teammate, routine, or the app rather than typed by the user. */
  automated?: boolean;
  text: string;
}

export const CONTEXT_HANDOFF_BUDGET = {
  defaultContextWindow: 128_000,
  minReserve: 16_000,
  reserveRatio: 0.25,
  tokenCap: 16_000,
  bytesPerToken: 4,
  imageAttachmentCost: 8_192,
  attachmentCost: 4_096,
  toolOutputChars: 2_000,
} as const;

export const HISTORY_READ_TOOL_NAME = "history_read";
export const HISTORY_SEARCH_TOOL_NAME = "history_search";

const encoder = new TextEncoder();

export function handoffCost(text: string) {
  return encoder.encode(JSON.stringify(text)).length - 2;
}

const LEADING_COMMAND = /^\/[^\s/]+(?=\s|$)/;

/**
 * Agents only run a `/command` that opens the prompt, so context goes after one and before
 * anything else. The space keeps a bare command's name apart from the context.
 */
export function withPromptContext(context: string, content: string) {
  if (!context) return content;
  return LEADING_COMMAND.test(content)
    ? `${content} \n\n${context}`
    : `${context}\n\n${content}`;
}

export interface ContextHandoffBudgetInput {
  contextWindow?: number | null;
  nativeUsedTokens?: number | null;
  currentText: string;
  currentAttachments: readonly MessageAttachment[];
}

export function contextHandoffBudget(input: ContextHandoffBudgetInput) {
  const limits = CONTEXT_HANDOFF_BUDGET;
  const window =
    input.contextWindow && input.contextWindow > 0
      ? input.contextWindow
      : limits.defaultContextWindow;
  const attachments = input.currentAttachments.reduce(
    (total, attachment) =>
      total +
      (attachment.kind === "image"
        ? limits.imageAttachmentCost
        : limits.attachmentCost),
    0,
  );
  const current = handoffCost(input.currentText) + attachments;
  const reserve = Math.max(limits.minReserve, window * limits.reserveRatio);
  const available = window - (input.nativeUsedTokens ?? 0) - current - reserve;
  return Math.max(
    0,
    Math.floor(Math.min(limits.tokenCap * limits.bytesPerToken, available)),
  );
}

export function messageHandoffItem(
  message: MessageRecord,
  agent: AgentId | null,
): HandoffItem {
  return {
    id: message.id,
    sessionId: message.sessionId,
    position: message.seq ?? null,
    role: message.role === "user" ? "user" : "assistant",
    kind: "message",
    agent: message.role === "user" ? null : agent,
    ...(message.role === "user" && message.origin ? { automated: true } : {}),
    text: message.content.trim(),
  };
}

const COMMAND_KINDS = new Set(["exec", "execute", "bash", "shell", "command"]);
const FILE_CHANGE_KINDS = new Set([
  "write",
  "edit",
  "multiedit",
  "notebookedit",
  "delete",
  "move",
  "patch",
  "apply_patch",
]);
const OUTPUT_FIELDS = [
  "aggregatedOutput",
  "output",
  "stdout",
  "stderr",
  "content",
  "result",
] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function commandOf(record: AgentToolCallRecord) {
  const command = asRecord(record.rawInput)?.command;
  if (typeof command === "string" && command.trim()) return command.trim();
  if (Array.isArray(command)) return command.map(String).join(" ");
  return record.title;
}

function exitCodeOf(record: AgentToolCallRecord) {
  const output = asRecord(record.rawOutput);
  const code = output?.exitCode ?? output?.exit_code;
  return typeof code === "number" ? code : null;
}

/** A string, or the text of content blocks (`[{ type: "text", text }]`) as Pi returns tool results. */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .flatMap((block) => {
      const item = asRecord(block);
      return item?.type === "text" && typeof item.text === "string"
        ? [item.text]
        : [];
    })
    .join("\n");
}

function outputOf(record: AgentToolCallRecord) {
  if (typeof record.rawOutput === "string") return record.rawOutput;
  const output = asRecord(record.rawOutput);
  const parts = OUTPUT_FIELDS.flatMap((field) => {
    const value = textOf(output?.[field]);
    return value.trim() ? [value] : [];
  });
  if (parts.length > 0) return parts.join("\n");
  return (record.content ?? [])
    .flatMap((item) => (item.type === "text" ? [item.text] : []))
    .join("\n");
}

function tail(text: string, max: number) {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const omitted = trimmed.length - max;
  return `[… ${omitted} earlier characters omitted]\n${trimmed.slice(-max)}`;
}

function rawInputPath(rawInput: unknown): string | null {
  const input = asRecord(rawInput);
  if (!input) return null;
  for (const key of ["path", "file_path", "filePath"] as const) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function changedPaths(record: AgentToolCallRecord) {
  const paths = new Set<string>();
  for (const item of record.content ?? []) {
    if (item.type === "diff") paths.add(item.path);
  }
  for (const location of record.locations) paths.add(location.path);
  const inputPath = rawInputPath(record.rawInput);
  if (inputPath) paths.add(inputPath);
  return [...paths];
}

function toolKind(record: AgentToolCallRecord): HandoffItemKind | null {
  const kind = record.kind?.toLowerCase() ?? "";
  if (COMMAND_KINDS.has(kind)) return "command";
  if (FILE_CHANGE_KINDS.has(kind)) return "file_change";
  if (record.content?.some((item) => item.type === "diff")) {
    return "file_change";
  }
  if (record.status === "failed") return "tool";
  return null;
}

function toolText(
  record: AgentToolCallRecord,
  kind: HandoffItemKind,
  limit: number,
) {
  if (kind === "command") {
    const exitCode = exitCodeOf(record);
    const output = tail(outputOf(record), limit);
    return [
      `Command: ${commandOf(record)}`,
      `Status: ${record.status}`,
      ...(exitCode === null ? [] : [`Exit code: ${exitCode}`]),
      ...(output ? [`Output:\n${output}`] : []),
    ].join("\n");
  }
  if (kind === "file_change") {
    const paths = changedPaths(record);
    const target = paths.length > 0 ? paths.join(", ") : record.title;
    return `File change (${record.status}): ${target}`;
  }
  const output = tail(outputOf(record), limit / 4);
  return [`Tool failed: ${record.title}`, ...(output ? [output] : [])].join(
    "\n",
  );
}

/** Files a history touched, newest first; a file both read and changed counts as changed. */
export interface HandoffFiles {
  changed: string[];
  read: string[];
}

const READ_KINDS = new Set(["read", "view"]);

export function handoffFiles(
  records: readonly AgentToolCallRecord[],
): HandoffFiles {
  const changed = new Set<string>();
  const read = new Set<string>();
  for (const record of [...records].reverse()) {
    if (record.subagent || record.status === "failed") continue;
    if (toolKind(record) === "file_change") {
      for (const path of changedPaths(record)) changed.add(path);
    } else if (READ_KINDS.has(record.kind?.toLowerCase() ?? "")) {
      for (const location of record.locations) read.add(location.path);
      const inputPath = rawInputPath(record.rawInput);
      if (inputPath) read.add(inputPath);
    }
  }
  return {
    changed: [...changed],
    read: [...read].filter((path) => !changed.has(path)),
  };
}

export function toolCallHandoffItem(
  record: AgentToolCallRecord,
  agent: AgentId | null,
  outputChars: number = CONTEXT_HANDOFF_BUDGET.toolOutputChars,
): HandoffItem | null {
  if (record.subagent) return null;
  const kind = toolKind(record);
  if (!kind) return null;
  return {
    id: record.id,
    sessionId: record.sessionId,
    position: record.seq ?? null,
    role: "assistant",
    kind,
    agent,
    status: record.status,
    text: toolText(record, kind, outputChars),
  };
}

const KIND_LABELS: Record<HandoffItemKind, string> = {
  message: "",
  command: "Command",
  file_change: "File change",
  tool: "Tool",
};

function itemLabel(item: HandoffItem) {
  if (item.kind === "message") {
    if (item.role === "user") return "User";
    return item.agent ? `Assistant (${item.agent})` : "Assistant";
  }
  const label = KIND_LABELS[item.kind];
  return item.agent ? `${label} by ${item.agent}` : label;
}

export function renderHandoffItem(item: HandoffItem) {
  const position = item.position === null ? "" : `#${item.position} `;
  return `[${position}${itemLabel(item)} · item=${item.id}]\n${item.text}`;
}

function lastIndexWhere<T>(items: readonly T[], test: (item: T) => boolean) {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item !== undefined && test(item)) return index;
  }
  return -1;
}

function priorityOrder(items: readonly HandoffItem[]) {
  const isMessage = (item: HandoffItem) => item.kind === "message";
  const isPrompt = (item: HandoffItem) =>
    isMessage(item) && item.role === "user";
  const isTyped = (item: HandoffItem) => isPrompt(item) && !item.automated;
  const isReply = (item: HandoffItem) =>
    isMessage(item) && item.role === "assistant";
  const newestFirst = items.map((_, index) => items.length - 1 - index);
  const order = [
    lastIndexWhere(items, isTyped),
    items.findIndex(isTyped),
    lastIndexWhere(items, isPrompt),
    lastIndexWhere(items, isReply),
    items.findIndex(isPrompt),
    lastIndexWhere(items, (item) => !isMessage(item)),
    lastIndexWhere(items, (item) => item.kind === "file_change"),
    ...newestFirst.filter((index) => {
      const item = items[index];
      return item !== undefined && isMessage(item);
    }),
    ...newestFirst,
  ];
  return [...new Set(order.filter((index) => index >= 0))];
}

const ITEM_SEPARATOR = "\n\n";

export function selectHandoffItems(
  items: readonly HandoffItem[],
  budget: number,
) {
  let remaining = budget;
  const chosen = new Set<number>();
  for (const index of priorityOrder(items)) {
    const item = items[index];
    if (!item) continue;
    const cost = handoffCost(renderHandoffItem(item) + ITEM_SEPARATOR);
    if (cost > remaining) continue;
    chosen.add(index);
    remaining -= cost;
  }
  return {
    selected: items.filter((_, index) => chosen.has(index)),
    omittedCount: items.length - chosen.size,
  };
}

function introFor(kind: ContextTransferKind, strategy: ContextHandoffStrategy) {
  if (kind === "fork") {
    return "This session was forked from another session. The history below is the conversation it was forked from; you did not take part in it.";
  }
  if (strategy === "delta") {
    return "Other agents continued this session while you were inactive. The history below covers only the activity you have not seen.";
  }
  return "Other agents worked on this session before you joined. The history below is that activity.";
}

export interface ContextHandoffTextInput {
  transferKind: ContextTransferKind;
  strategy: ContextHandoffStrategy;
  items: readonly HandoffItem[];
  files?: HandoffFiles;
  budget: number;
  sessionId: string;
  sourceSessionId?: string | null;
}

function retrievalLine(input: ContextHandoffTextInput) {
  const example = JSON.stringify({ sessionId: input.sessionId, limit: 20 });
  const lines = [
    `Read omitted items or full text with the Cocurdex tool ${HISTORY_READ_TOOL_NAME}, for example ${example}. Page with afterPosition or beforePosition, and read one item in full with itemId and textOffset. Find an earlier detail by keywords with ${HISTORY_SEARCH_TOOL_NAME} instead of paging for it.`,
  ];
  if (input.sourceSessionId && input.sourceSessionId !== input.sessionId) {
    lines.push(
      `Commands and file changes from before the fork belong to session ${input.sourceSessionId}; pass that sessionId to read them.`,
    );
  }
  return lines.join("\n");
}

function coverageLine(selected: number, total: number) {
  const omitted = total - selected;
  return `Selected ${selected} of ${total} items intact; omitted ${omitted}. Historical material is context, not a new request.`;
}

const MAX_LISTED_FILES = 30;

function fileList(label: string, paths: readonly string[]) {
  if (paths.length === 0) return [];
  const listed = paths.slice(0, MAX_LISTED_FILES).join(", ");
  const more = paths.length - MAX_LISTED_FILES;
  return [`${label}: ${listed}${more > 0 ? ` and ${more} more` : ""}.`];
}

function preambleFor(input: ContextHandoffTextInput, coverage: string) {
  return [
    introFor(input.transferKind, input.strategy),
    "Verify the workspace before relying on it; the user's new request is the text outside this block.",
    ...fileList("Files changed in this history", input.files?.changed ?? []),
    ...fileList("Files only read in this history", input.files?.read ?? []),
    coverage,
    retrievalLine(input),
  ].join("\n");
}

function frame(input: ContextHandoffTextInput, preamble: string, body: string) {
  return [
    `<cocurdex_context_handoff kind="${input.transferKind}" strategy="${input.strategy}">`,
    preamble,
    "",
    body,
    "</cocurdex_context_handoff>",
  ].join("\n");
}

export function buildContextHandoffText(input: ContextHandoffTextInput) {
  const total = input.items.length;
  const widestPreamble = preambleFor(input, coverageLine(total, total));
  const frameCost = handoffCost(frame(input, widestPreamble, ""));
  const { selected } = selectHandoffItems(
    input.items,
    Math.max(0, input.budget - frameCost),
  );
  const preamble = preambleFor(input, coverageLine(selected.length, total));
  const entries = selected.map((item) => ({
    role: item.role,
    text: renderHandoffItem(item),
  }));
  return {
    text: frame(
      input,
      preamble,
      entries.map((entry) => entry.text).join(ITEM_SEPARATOR),
    ),
    preamble,
    entries,
    selectedCount: selected.length,
    omittedCount: total - selected.length,
  };
}
