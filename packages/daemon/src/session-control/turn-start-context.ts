import type {
  ContextTransferRecord,
  MessageRecord,
  SessionRecord,
} from "@cocurdex/shared";
import {
  buildContextHandoffText,
  contextHandoffBudget,
  isChatSession,
  isHandoffVisibleMessage,
  resolveStartContext,
  withPromptContext,
} from "@cocurdex/shared";
import { inspectRunPolicy } from "../delegation";
import type { MemoryService } from "../memory";
import {
  BACKGROUND_SECTION,
  backgroundRunPolicy,
  backgroundSection,
  inboxTurnContent,
  isPostedMessage,
  type PersonalAgentService,
  personaMemoryScope,
  personaSystemSections,
  postedMessagesSinceReply,
  unansweredInputsBefore,
} from "../personal";
import {
  ROUTINE_RUN_SECTION,
  type RoutineService,
  routineRunPolicy,
  routineRunSection,
} from "../routines";
import type { RuntimePersistence } from "../runtime";
import type { DaemonState } from "../state";
import {
  collectHandoffItems,
  type SessionActivityReader,
} from "./session-activity";

export interface TurnStartContextDeps {
  state: DaemonState;
  personalAgents: PersonalAgentService;
  memory: MemoryService;
  routines: RoutineService;
  /** What the assistant has under way, rendered for the start of its turn. */
  assistantState(personaId: string, sessionId: string): Promise<string | null>;
  /** Whether the session is an assistant's background thread working through a batch. */
  handlingEvents(sessionId: string): boolean;
  announceAgentChange(): void;
}

/**
 * What a session's next turn starts from: the prompt with memory and persona context, the history
 * the agent sees, and the handoff from another agent or a fork when its provider thread is new.
 */
export class TurnStartContext {
  constructor(private readonly deps: TurnStartContextDeps) {}

  async prepare(
    session: SessionRecord,
    userMessage: MessageRecord,
    history: MessageRecord[],
    persistence: RuntimePersistence,
  ) {
    const pending = this.deps.state.findPendingContextTransfer(session.id);
    const runs = this.deps.state.listRunsBySessionId(session.id);
    const priorMessages = history.filter(
      (message) => message.id !== userMessage.id,
    );
    const chatSession = isChatSession(session);
    const sessionKind = session.sessionKind ?? "main";
    const persona = this.deps.personalAgents.personaForSession(session);
    if (sessionKind === "personal" && !persona)
      throw new Error("Personal assistant memory scope is unavailable.");
    const memoryContext =
      !chatSession && sessionKind === "subagent"
        ? null
        : await this.deps.memory.buildTurnContext(
            session,
            userMessage.content,
            chatSession ? "chat" : "agent",
            persona ? personaMemoryScope(persona.id).read : null,
            priorMessages,
          );
    const resolution = resolveStartContext({
      targetAgentType: session.agentType,
      priorMessages,
      runs,
      hasProviderThread: persistence.providerSession !== null,
      pendingFork: pending?.kind === "fork",
    });
    const personaRole = persona
      ? await this.deps.state.getAgentRole(persona.roleId)
      : null;
    const routine = this.deps.routines.runningRoutine(session.id);
    const background = this.deps.handlingEvents(session.id);
    const systemSections = persona
      ? {
          ...personaSystemSections({
            instructions: personaRole?.instructions ?? null,
            soul: persona.soul,
            userAddress: persona.userAddress,
          }),
          ...(routine
            ? { [ROUTINE_RUN_SECTION]: routineRunSection(routine) }
            : {}),
          ...(background ? { [BACKGROUND_SECTION]: backgroundSection() } : {}),
        }
      : undefined;
    const runPolicy = routine
      ? routineRunPolicy(routine.access)
      : background
        ? backgroundRunPolicy()
        : userMessage.origin &&
            this.deps.state.data.workReports.mode(session.id) === "inspect"
          ? inspectRunPolicy(session.agentType)
          : null;
    const assistantState = persona
      ? await this.deps.assistantState(persona.id, session.id)
      : null;
    const turnContext = [memoryContext?.brief, assistantState]
      .filter(Boolean)
      .join("\n\n");
    if (resolution.kind === "native") {
      if (pending?.kind === "fork") {
        this.consumeNativeFork(pending, session, userMessage, priorMessages);
      }
      const content = persona
        ? inboxTurnContent(
            unansweredInputsBefore(priorMessages),
            userMessage.content,
          )
        : userMessage.content;
      return {
        content: withPromptContext(turnContext, content),
        history: persona
          ? history.filter((message) => !isPostedMessage(message))
          : history,
        contextHandoff: undefined,
        systemSections,
        runPolicy,
        postedMessages: persona ? postedMessagesSinceReply(priorMessages) : [],
        personaToolProfile: persona?.toolProfile,
        personaAllowedSkills: persona?.allowedSkills,
      };
    }
    const sourceSessionId =
      resolution.transferKind === "fork"
        ? (pending?.sourceSessionId ?? null)
        : null;
    const { items, files } = await collectHandoffItems(this.activityReader(), {
      targetSessionId: session.id,
      targetAgentType: session.agentType,
      messages: resolution.messages,
      runs,
      fork: sourceSessionId ? pending : null,
    });
    const handoff = buildContextHandoffText({
      transferKind: resolution.transferKind,
      strategy: resolution.strategy,
      items,
      files,
      budget: contextHandoffBudget({
        contextWindow: session.providerSnapshot?.modelContextWindow,
        currentText: userMessage.content,
        currentAttachments: userMessage.attachments,
      }),
      sessionId: session.id,
      sourceSessionId,
    });
    const handoffText = handoff.text;
    const consumedAt = new Date().toISOString();
    const consumption = {
      targetAgentType: session.agentType,
      sourceAgentTypes:
        resolution.sourceAgentTypes.length > 0
          ? resolution.sourceAgentTypes
          : (pending?.sourceAgentTypes ?? []),
      strategy: resolution.strategy,
      coveredMessageCount: resolution.messages.length,
      handoffText,
      consumedByMessageId: userMessage.id,
      consumedAt,
    };
    if (pending && resolution.transferKind === "fork") {
      this.deps.state.consumeContextTransfer(pending.id, consumption);
    } else {
      this.deps.state.insertContextTransfer({
        id: crypto.randomUUID(),
        kind: "agent_switch",
        sourceSessionId: session.id,
        targetSessionId: session.id,
        sourceMessageId: priorMessages.at(-1)?.id ?? null,
        status: "consumed",
        createdAt: consumedAt,
        ...consumption,
      });
    }
    this.deps.announceAgentChange();
    return {
      content: withPromptContext(turnContext, userMessage.content),
      history: resolution.freshProviderThread ? [userMessage] : history,
      contextHandoff: {
        text: handoff.text,
        preamble: handoff.preamble,
        entries: handoff.entries,
      },
      systemSections,
      runPolicy,
      postedMessages: [],
      personaToolProfile: persona?.toolProfile,
      personaAllowedSkills: persona?.allowedSkills,
    };
  }

  async personaMemoryScopeFor(sessionId: string) {
    const session = await this.deps.state.getSession(sessionId);
    const persona = session
      ? this.deps.personalAgents.personaForSession(session)
      : null;
    if (session?.sessionKind === "personal" && !persona)
      throw new Error("Personal assistant memory scope is unavailable.");
    return persona ? personaMemoryScope(persona.id) : null;
  }

  activityReader(): SessionActivityReader {
    return {
      listMessages: (id) => this.deps.state.listMessagesBySessionId(id),
      listToolCalls: (id) => this.deps.state.listToolCallsBySessionId(id),
      listRuns: (id) => this.deps.state.listRunsBySessionId(id),
      listTransfers: (id) => this.deps.state.listContextTransfers(id),
    };
  }

  private consumeNativeFork(
    transfer: ContextTransferRecord,
    session: SessionRecord,
    userMessage: MessageRecord,
    priorMessages: readonly MessageRecord[],
  ) {
    this.deps.state.consumeContextTransfer(transfer.id, {
      targetAgentType: session.agentType,
      sourceAgentTypes: transfer.sourceAgentTypes,
      strategy: "native",
      coveredMessageCount: priorMessages.filter(isHandoffVisibleMessage).length,
      handoffText: null,
      consumedByMessageId: userMessage.id,
      consumedAt: new Date().toISOString(),
    });
    this.deps.announceAgentChange();
  }
}
