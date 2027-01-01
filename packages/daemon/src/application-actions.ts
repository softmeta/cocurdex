import crypto from "node:crypto";
import type { ApplicationActionRepository } from "@cocurdex/db";
import {
  type AgentRequestRecord,
  type ApplicationAction,
  type ApplicationActionBasis,
  type ApplicationApprovalScope,
  type ApplicationRisk,
  type AssistantAutonomy,
  applicationArgsPreview,
  applicationVerdict,
  type CreateAgentRequestPayload,
  type ListApplicationActionsPayload,
  ReasonError,
  type SetApplicationRulePayload,
} from "@cocurdex/shared";

const LIST_LIMIT = 100;

/** Who makes a call, and on whose word. */
export interface ApplicationCaller {
  personaId: string;
  sessionId: string;
  /** The session its approval card belongs to and the answer returns to. */
  requestSessionId: string;
  background: boolean;
  askedByUser: boolean;
  goalIssueId: string | null;
}

export interface ApplicationCall {
  connectionId: string;
  connectionRevision: string;
  applicationName: string;
  tool: string;
  risk: ApplicationRisk;
  args: Record<string, unknown>;
}

export interface ApplicationActionsDeps {
  repository: ApplicationActionRepository;
  autonomy(personaId: string): AssistantAutonomy;
  request(payload: CreateAgentRequestPayload): { request: AgentRequestRecord };
  announceChanged(): void;
  now?: () => string;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
}

export function applicationArgsHash(args: Record<string, unknown>) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical(args)))
    .digest("hex");
}

const SCOPE_LABELS: Record<ApplicationApprovalScope, string> = {
  once: "Only this time",
  goal: "For this goal",
  always: "Always for this assistant",
};

/** Decides whether an assistant's call may go out, and keeps a record of each one that changes something. */
export class ApplicationActions {
  constructor(private readonly deps: ApplicationActionsDeps) {}

  recover() {
    this.deps.repository.markInterrupted(this.now());
  }

  list(payload: ListApplicationActionsPayload = {}) {
    return this.deps.repository.list({
      personaId: payload.personaId ?? null,
      goalIssueId: payload.goalIssueId ?? null,
      limit: Math.min(payload.limit ?? LIST_LIMIT, LIST_LIMIT),
    });
  }

  rules(personaId: string) {
    return this.deps.repository
      .grants(personaId)
      .filter((grant) => grant.goalIssueId === null);
  }

  setRule(payload: SetApplicationRulePayload) {
    const { rule, ...target } = payload;
    const grant = { ...target, goalIssueId: null };
    if (rule) {
      this.deps.repository.saveGrant({ ...grant, rule, createdAt: this.now() });
    } else {
      this.deps.repository.deleteGrant(grant);
    }
    this.deps.announceChanged();
    return this.rules(payload.personaId);
  }

  forgetPersona(personaId: string) {
    this.deps.repository.deleteByPersona(personaId);
  }

  /** Runs the call when it is allowed; otherwise asks the user and refuses it for now. */
  async run<T>(
    caller: ApplicationCaller,
    call: ApplicationCall,
    execute: () => Promise<T>,
    isError: (result: T) => boolean,
  ): Promise<T> {
    if (call.risk === "read") return execute();
    const action = this.authorize(caller, call);
    try {
      const result = await execute();
      this.finish(action, isError(result) ? "failed" : "succeeded", null);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.finish(action, "unknown", message);
      throw new ReasonError(
        "application.resultUnknown",
        `No answer came back, so this call may have taken effect: ${message}. Read the current state in the application before doing anything else, and do not send it again unless that shows it did not happen.`,
      );
    }
  }

  /** The answer to an approval card decides the call it was filed for. */
  resolved(request: AgentRequestRecord) {
    if (request.kind !== "approval") return;
    const action = this.deps.repository.findByRequest(request.id);
    if (action?.state !== "proposed") return;
    if (request.status !== "done") {
      this.deps.repository.save({ ...action, state: "declined" });
      return;
    }
    const scope = request.answer?.option;
    this.deps.repository.save({
      ...action,
      state: "approved",
      basis: "approval",
    });
    if (action.risk === "high" || (scope !== "goal" && scope !== "always")) {
      return;
    }
    this.deps.repository.saveGrant({
      personaId: action.personaId,
      connectionId: action.connectionId,
      tool: action.tool,
      goalIssueId: scope === "goal" ? action.goalIssueId : null,
      rule: "allow",
      createdAt: this.now(),
    });
  }

  private authorize(
    caller: ApplicationCaller,
    call: ApplicationCall,
  ): ApplicationAction {
    const { repository } = this.deps;
    const argsHash = applicationArgsHash(call.args);
    const previous = repository.latest({
      personaId: caller.personaId,
      connectionId: call.connectionId,
      tool: call.tool,
      argsHash,
    });
    if (
      previous?.state === "approved" &&
      previous.connectionRevision === call.connectionRevision &&
      repository.claim(previous.id)
    ) {
      return { ...previous, state: "running" };
    }
    const autonomy = this.deps.autonomy(caller.personaId);
    const uncertain =
      autonomy !== "legacy" &&
      (previous?.state === "unknown" || previous?.state === "running");
    const verdict = uncertain
      ? "ask"
      : applicationVerdict({
          autonomy,
          risk: call.risk,
          askedByUser: caller.askedByUser,
          rule: this.rule(caller, call),
        });
    if (verdict === "ask") {
      return this.ask(caller, call, argsHash, uncertain);
    }
    const action = this.record(caller, call, argsHash, {
      basis: verdict,
      state: "running",
      requestId: null,
    });
    repository.save(action);
    return action;
  }

  private rule(caller: ApplicationCaller, call: ApplicationCall) {
    const grants = this.deps.repository
      .grants(caller.personaId)
      .filter(
        (grant) =>
          grant.connectionId === call.connectionId && grant.tool === call.tool,
      );
    const general = grants.find((grant) => grant.goalIssueId === null);
    const forGoal = caller.goalIssueId
      ? grants.find((grant) => grant.goalIssueId === caller.goalIssueId)
      : undefined;
    return (forGoal ?? general)?.rule ?? null;
  }

  private ask(
    caller: ApplicationCaller,
    call: ApplicationCall,
    argsHash: string,
    uncertain: boolean,
  ): never {
    const preview = applicationArgsPreview(call.args);
    const scopes: ApplicationApprovalScope[] =
      call.risk === "high" || uncertain
        ? ["once"]
        : [
            "once",
            ...(caller.goalIssueId ? (["goal"] as const) : []),
            "always",
          ];
    const { request } = this.deps.request({
      sessionId: caller.requestSessionId,
      kind: "approval",
      key: `application:${caller.personaId}:${call.connectionId}:${call.tool}:${argsHash}`.slice(
        0,
        200,
      ),
      title: `${call.applicationName} · ${call.tool}`.slice(0, 200),
      detail: uncertain
        ? `An earlier identical call ended without an answer and may have taken effect.\n\n${preview}`
        : preview,
      options: scopes.map((scope) => ({
        id: scope,
        label: SCOPE_LABELS[scope],
      })),
      goalIssueId: caller.goalIssueId,
      background: caller.background,
    });
    if (!this.deps.repository.findByRequest(request.id)) {
      this.deps.repository.save(
        this.record(caller, call, argsHash, {
          basis: null,
          state: "proposed",
          requestId: request.id,
        }),
      );
    }
    throw new ReasonError(
      "application.needsApproval",
      `The user was asked to approve this exact call (request ${request.id}). Go on with what does not depend on it; you are told when they decide. Do not look for another way to do the same thing.`,
    );
  }

  private record(
    caller: ApplicationCaller,
    call: ApplicationCall,
    argsHash: string,
    state: {
      basis: ApplicationActionBasis | null;
      state: ApplicationAction["state"];
      requestId: string | null;
    },
  ): ApplicationAction {
    return {
      id: crypto.randomUUID(),
      personaId: caller.personaId,
      sessionId: caller.sessionId,
      goalIssueId: caller.goalIssueId,
      connectionId: call.connectionId,
      connectionRevision: call.connectionRevision,
      applicationName: call.applicationName,
      tool: call.tool,
      argsHash,
      argsPreview: applicationArgsPreview(call.args),
      risk: call.risk,
      error: null,
      createdAt: this.now(),
      finishedAt: null,
      ...state,
    };
  }

  private finish(
    action: ApplicationAction,
    state: "succeeded" | "failed" | "unknown",
    error: string | null,
  ) {
    this.deps.repository.save({
      ...action,
      state,
      error: error?.slice(0, 500) ?? null,
      finishedAt: this.now(),
    });
    this.deps.announceChanged();
  }

  private now() {
    return this.deps.now?.() ?? new Date().toISOString();
  }
}
