import { createHash } from "node:crypto";
import type {
  AgentPermissionMode,
  AgentPermissionRequestPayload,
  AgentQuestionRequestPayload,
} from "@cocurdex/shared";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type ConversationId,
  defineSignal,
  defineTool,
  type Harness,
  type TaskId,
  type ToolHookCall,
} from "@earendil-works/pi-durable";
import { arr, bool, nullable, obj, opt, str } from "@earendil-works/pi-schema";
import { createPermissionOptions } from "../shared/permission-options";
import { CocurdexRunDoc } from "./durable-docs";

export const PERMISSION_ANSWER = defineSignal({
  name: "cocurdex.permission",
  version: 1,
  schema: obj({ allow: bool() }),
});

export const QUESTION_ANSWER = defineSignal({
  name: "cocurdex.question",
  version: 1,
  schema: obj({ answer: nullable(str()) }),
});

export const ASK_USER_TOOL = "ask_user";

/** What a gated tool needs from the user: run a command, or change files. */
export type PiApprovalKind = "execute" | "edit";

const TOOL_APPROVAL_KIND: Record<string, PiApprovalKind> = {
  bash: "execute",
  powershell: "execute",
  write: "edit",
  edit: "edit",
};

const GATED_KINDS: Partial<
  Record<AgentPermissionMode, readonly PiApprovalKind[]>
> = {
  "pi-ask": ["execute", "edit"],
  "pi-accept-edits": ["execute"],
};

/** The approval a call needs under a permission mode, or null when it runs without asking. */
export function piApprovalKind(
  toolName: string,
  permissionMode: AgentPermissionMode | null,
): PiApprovalKind | null {
  const kind = TOOL_APPROVAL_KIND[toolName];
  if (!kind || !permissionMode) return null;
  return GATED_KINDS[permissionMode]?.includes(kind) ? kind : null;
}

/**
 * The signal key of one approval: the tool and its arguments as the gate saw them, so a call
 * whose arguments changed asks again instead of reusing an answer given for other arguments.
 */
export function approvalKey(call: Pick<ToolHookCall, "name" | "arguments">) {
  return createHash("sha256")
    .update(JSON.stringify([call.name, call.arguments]))
    .digest("base64url");
}

type PermissionRequest = Omit<
  AgentPermissionRequestPayload,
  "sessionId" | "providerId"
>;
type QuestionRequest = Omit<
  AgentQuestionRequestPayload,
  "sessionId" | "providerId"
>;

export type PendingInteraction =
  | {
      kind: "permission";
      conversationId: ConversationId;
      taskId: TaskId;
      key: string;
      approval: PiApprovalKind;
      request: PermissionRequest;
    }
  | {
      kind: "question";
      conversationId: ConversationId;
      taskId: TaskId;
      key: string;
      request: QuestionRequest;
    };

/** The user's answer, or null when the request was cancelled and the call stays parked. */
export type InteractionAnswer =
  | { kind: "permission"; allow: boolean; always: boolean }
  | { kind: "question"; answer: string | null }
  | null;

export type InteractionHandler = (
  pending: PendingInteraction,
) => Promise<InteractionAnswer>;

function pendingId(taskId: TaskId, key: string) {
  return `${taskId}\u0000${key}`;
}

/**
 * Parked approvals and questions of every conversation on one Harness, waiting for the session
 * that shows them. A gate runs again after every wake, registry change, and Harness open, so a
 * request raised twice is shown once; one raised before its session attaches (a run resumed
 * after a restart) is shown when it attaches. The answer wakes the parked call through its signal.
 */
export class DurableInteractions {
  private readonly pending = new Map<string, PendingInteraction>();
  private readonly shown = new Map<string, InteractionHandler>();
  private readonly handlers = new Map<ConversationId, InteractionHandler>();

  constructor(
    private readonly harness: () => Promise<Harness>,
    private readonly onAnswered: (
      pending: PendingInteraction,
      answer: NonNullable<InteractionAnswer>,
    ) => Promise<void> = async () => {},
  ) {}

  raise(pending: PendingInteraction) {
    const id = pendingId(pending.taskId, pending.key);
    if (this.pending.has(id)) return;
    this.pending.set(id, pending);
    const handler = this.handlers.get(pending.conversationId);
    if (handler) this.show(id, pending, handler);
  }

  /** Shows the conversation's parked requests through `handler` until the returned detach runs. */
  attach(conversationId: ConversationId, handler: InteractionHandler) {
    this.handlers.set(conversationId, handler);
    for (const [id, pending] of this.pending) {
      if (pending.conversationId === conversationId) {
        this.show(id, pending, handler);
      }
    }
    return () => {
      if (this.handlers.get(conversationId) !== handler) return;
      this.handlers.delete(conversationId);
      for (const [id, owner] of this.shown) {
        if (owner === handler) this.shown.delete(id);
      }
    };
  }

  /** Forgets a conversation's requests once its run ended, so a later run does not show them. */
  forget(conversationId: ConversationId) {
    for (const [id, pending] of this.pending) {
      if (pending.conversationId !== conversationId) continue;
      this.pending.delete(id);
      this.shown.delete(id);
    }
  }

  private show(
    id: string,
    pending: PendingInteraction,
    handler: InteractionHandler,
  ) {
    if (this.shown.get(id) === handler) return;
    this.shown.set(id, handler);
    void handler(pending).then(
      (answer) => this.answer(id, pending, handler, answer),
      () => this.unshow(id, handler),
    );
  }

  private unshow(id: string, handler: InteractionHandler) {
    if (this.shown.get(id) === handler) this.shown.delete(id);
  }

  private async answer(
    id: string,
    pending: PendingInteraction,
    handler: InteractionHandler,
    answer: InteractionAnswer,
  ) {
    if (this.pending.get(id) !== pending) return;
    if (answer === null) {
      this.unshow(id, handler);
      return;
    }
    this.pending.delete(id);
    this.shown.delete(id);
    await this.onAnswered(pending, answer);
    const harness = await this.harness();
    if (answer.kind === "permission") {
      await harness.signal(
        pending.taskId,
        PERMISSION_ANSWER,
        pending.key,
        { allow: answer.allow },
        BACKGROUND_CONTEXT,
      );
      return;
    }
    if (answer.kind === "question") {
      await harness.signal(
        pending.taskId,
        QUESTION_ANSWER,
        pending.key,
        { answer: answer.answer },
        BACKGROUND_CONTEXT,
      );
    }
  }
}

function firstLine(text: string, max = 200) {
  const line = text.split(/\r?\n/, 1)[0] ?? "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/** The permission request the user sees for a gated call. */
export function piPermissionRequest(
  call: Pick<ToolHookCall, "id" | "name" | "arguments">,
  approval: PiApprovalKind,
): PermissionRequest {
  const args = call.arguments as Record<string, unknown>;
  const path = typeof args.path === "string" ? args.path : null;
  const command = typeof args.command === "string" ? args.command : "";
  const title =
    approval === "execute"
      ? `Run ${firstLine(command)}`
      : `${call.name === "write" ? "Write" : "Edit"} ${path ?? "a file"}`;
  return {
    kind: call.name,
    title,
    description:
      approval === "execute" && command.includes("\n") ? command : null,
    rawInput: { toolName: call.name, input: call.arguments },
    rawInputVisible: false,
    access: {
      operation: approval === "execute" ? "use" : "edit",
      path,
    },
    locations: path ? [{ path }] : [],
    options: createPermissionOptions([
      "reject_once",
      "allow_once",
      "allow_always",
    ]),
  };
}

const questionOption = obj({
  label: str({ description: "Short choice text" }),
  description: str({ description: "What choosing it means" }),
});

/** `ask_user` raises a question for `interactions` and parks the call until the answer comes. */
export function createAskUserTool(interactions: DurableInteractions) {
  return defineTool({
    name: ASK_USER_TOOL,
    description:
      "Ask the user a question and wait for the answer. Use it only when you cannot continue without their decision; offer options when the choices are known.",
    parameters: obj({
      question: str({ description: "The question, complete and specific" }),
      header: opt(str({ description: "A short label for the question" })),
      options: opt(
        arr(questionOption, { description: "Choices to pick from" }),
      ),
      multiSelect: opt(
        bool({ description: "Whether several options may be picked" }),
      ),
    }),
    replay: "safe",
    async execute(args, api, context) {
      const state = await api.readSignal(QUESTION_ANSWER, "answer", context);
      if (state?.kind === "value") {
        const text =
          state.value.answer === null
            ? "The user did not answer."
            : `The user answered: ${state.value.answer}`;
        return { output: [{ type: "text", text }] };
      }
      const run = await api.snapshot(
        CocurdexRunDoc,
        api.conversationId,
        context,
      );
      if (run?.policy?.unattended) {
        return {
          output: [
            {
              type: "text",
              text: "The user is not watching this run and cannot answer. Put the question in your report instead.",
            },
          ],
          isError: true,
        };
      }
      interactions.raise({
        kind: "question",
        conversationId: api.conversationId,
        taskId: api.taskId,
        key: "answer",
        request: {
          question: args.question,
          ...(args.header ? { header: args.header } : {}),
          ...(args.options ? { options: args.options } : {}),
          ...(args.multiSelect === undefined
            ? {}
            : { multiSelect: args.multiSelect }),
        },
      });
      return { kind: "sleep", signals: [QUESTION_ANSWER.key("answer")] };
    },
  });
}
