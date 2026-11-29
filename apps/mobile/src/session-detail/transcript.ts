import { getToolCallInputSummary } from "@cocurdex/client-runtime";
import {
  type AgentPermissionRequestRecord,
  type AgentPlanApprovalRecord,
  type AgentQuestionRequestRecord,
  type AgentToolCallRecord,
  type DelegationReportFold,
  type DelegationSource,
  foldDelegationReports,
  type ImageAttachment,
  isContextItemAttachment,
  isImageAttachment,
  type MessageRecord,
  type SessionInteractionSnapshot,
  stripPeerEnvelope,
} from "@cocurdex/shared";

export type PostedSource =
  | { kind: "brief" }
  | { kind: "followUp" }
  | { kind: "agentRequest"; title: string; outcome: "done" | "declined" }
  | { kind: "routine"; name: string }
  | { kind: "delegation"; sources: readonly DelegationSource[] };

export type TranscriptItem =
  | {
      kind: "user";
      id: string;
      text: string;
      images: ImageAttachment[];
      /** Titles of the notes, issues, and messages the user attached as context. */
      quotes?: readonly string[];
      report: DelegationSource | null;
      source?: PostedSource;
    }
  | {
      kind: "assistant";
      id: string;
      text: string;
      streaming: boolean;
      source: PostedSource | null;
    }
  | {
      kind: "tool";
      id: string;
      title: string;
      detail: string | null;
      status: AgentToolCallRecord["status"];
    };

export type PendingInteraction =
  | { kind: "permission"; record: AgentPermissionRequestRecord }
  | { kind: "question"; record: AgentQuestionRequestRecord }
  | { kind: "plan"; record: AgentPlanApprovalRecord };

export interface TranscriptInput {
  messages: readonly MessageRecord[];
  activeMessages: readonly MessageRecord[];
  toolCalls: readonly AgentToolCallRecord[];
  workspacePath: string | null;
  personal?: boolean;
}

interface Ordered {
  seq: number | undefined;
  at: string;
  item: TranscriptItem;
}

function compareOrdered(left: Ordered, right: Ordered) {
  if (left.seq !== undefined && right.seq !== undefined) {
    return left.seq - right.seq;
  }
  return left.at.localeCompare(right.at);
}

function messageItem(
  message: MessageRecord,
  streaming: boolean,
  fold: DelegationReportFold,
): TranscriptItem | null {
  if (message.kind === "reasoning") return null;
  if (fold.hiddenMessageIds.has(message.id)) return null;
  const report = fold.pendingByMessageId.get(message.id) ?? null;
  if (report) {
    return { kind: "user", id: message.id, text: "", images: [], report };
  }
  const images = message.attachments.filter(isImageAttachment);
  const text = message.content.trim() === "" ? "" : message.content;
  const origin = message.role === "user" ? message.origin : undefined;
  if (origin?.kind === "followUp" || origin?.kind === "agentRequest") {
    const note = stripPeerEnvelope(message.content);
    const source: PostedSource =
      origin.kind === "followUp"
        ? { kind: "followUp" }
        : {
            kind: "agentRequest",
            title: origin.title,
            outcome: origin.outcome,
          };
    return {
      kind: "user",
      id: message.id,
      text: note,
      images,
      report: null,
      source,
    };
  }
  const quotes = message.attachments
    .filter(isContextItemAttachment)
    .map((attachment) => attachment.title);
  if (
    message.role === "user" &&
    (text !== "" || images.length > 0 || quotes.length > 0)
  ) {
    return {
      kind: "user",
      id: message.id,
      text,
      images,
      ...(quotes.length > 0 ? { quotes } : {}),
      report: null,
    };
  }
  if (text === "") return null;
  if (message.role === "assistant") {
    return {
      kind: "assistant",
      id: message.id,
      text: message.content,
      streaming,
      source: postedSource(message, fold),
    };
  }
  return null;
}

function postedSource(
  message: MessageRecord,
  fold: DelegationReportFold,
): PostedSource | null {
  const sources = fold.sourcesByReplyId.get(message.id);
  if (sources?.length) return { kind: "delegation", sources };
  if (message.origin?.kind === "brief") return { kind: "brief" };
  if (message.origin?.kind === "routine") {
    return { kind: "routine", name: message.origin.routineName };
  }
  return null;
}

function orderedMessages(
  messages: readonly MessageRecord[],
  streaming: boolean,
  fold: DelegationReportFold,
): Ordered[] {
  return messages.flatMap((message) => {
    const item = messageItem(message, streaming, fold);
    return item ? [{ seq: message.seq, at: message.createdAt, item }] : [];
  });
}

function toolItem(
  call: AgentToolCallRecord,
  workspacePath: string | null,
): TranscriptItem {
  const title = call.title.charAt(0).toUpperCase() + call.title.slice(1);
  const summary = getToolCallInputSummary(call, workspacePath);
  const detail = summary && !title.includes(summary) ? summary : null;
  return { kind: "tool", id: call.id, title, detail, status: call.status };
}

export function buildTranscript(input: TranscriptInput): TranscriptItem[] {
  const finishedIds = new Set(input.messages.map((message) => message.id));
  const active = input.activeMessages.filter(
    (message) => !finishedIds.has(message.id),
  );
  const fold = foldDelegationReports([...input.messages, ...active], {
    personal: input.personal ?? false,
  });
  const finished = [
    ...orderedMessages(input.messages, false, fold),
    ...input.toolCalls.map((call) => ({
      seq: call.seq,
      at: call.startedAt,
      item: toolItem(call, input.workspacePath),
    })),
  ].sort(compareOrdered);
  const streaming = orderedMessages(active, true, fold).sort(compareOrdered);
  return [...finished, ...streaming].map((entry) => entry.item);
}

export function pendingInteraction(
  interactions: SessionInteractionSnapshot,
): PendingInteraction | null {
  const candidates: PendingInteraction[] = [
    ...interactions.permissions
      .filter((record) => record.status === "pending")
      .map((record) => ({ kind: "permission" as const, record })),
    ...interactions.questions
      .filter((record) => record.status === "pending")
      .map((record) => ({ kind: "question" as const, record })),
    ...interactions.planApprovals
      .filter((record) => record.status === "pending")
      .map((record) => ({ kind: "plan" as const, record })),
  ];
  candidates.sort((left, right) =>
    left.record.createdAt.localeCompare(right.record.createdAt),
  );
  return candidates[0] ?? null;
}
