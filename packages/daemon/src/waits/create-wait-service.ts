import type {
  AgentRequestRecord,
  AssistantWait,
  CreateAgentRequestPayload,
  IssueRecord,
  RunRecord,
  SendSessionCommand,
  SessionRecord,
} from "@cocurdex/shared";
import type { DelegationModule } from "../delegation";
import { logDaemonDiagnostic } from "../diagnostics";
import { type GoalService, mergeGoalChecks } from "../goals";
import type { AssistantBackground } from "../personal/assistant-background";
import type { DaemonState } from "../state";
import { createGitHubPullRequests } from "./pull-requests";
import { WaitService, waitLabel } from "./wait-service";

export interface WaitWiring {
  state: Pick<DaemonState, "getSession" | "getLatestRun" | "data">;
  goals(): GoalService;
  delegations(): Pick<DelegationModule, "send">;
  requests(): {
    create(payload: CreateAgentRequestPayload): unknown;
  };
  background: Pick<AssistantBackground, "handles" | "add" | "knows">;
  resolveIssue(ref: string): Promise<IssueRecord | null>;
  gitHubToken(personaId: string): Promise<string | null>;
  hasActiveRun(sessionId: string): boolean;
  submit(command: SendSessionCommand): Promise<unknown>;
  onExpired(personaId: string): void;
  announceChanged(): void;
}

const SIGN_IN_KEY = "github-sign-in";

export function isWaitSignIn(request: AgentRequestRecord) {
  return request.kind === "sign-in" && request.key === SIGN_IN_KEY;
}

function sessionOutcome(session: SessionRecord, run: RunRecord | null) {
  if (session.archivedAt) return "archived";
  return run?.status ?? "no turn was run";
}

export function createWaitService(wiring: WaitWiring) {
  const actorFor = (personaId: string) => ({
    kind: "session" as const,
    sessionId:
      wiring.state.data.personalAgents.getById(personaId)?.homeSessionId ??
      null,
  });
  const service: WaitService = new WaitService({
    repository: wiring.state.data.waits,
    providers: [createGitHubPullRequests()],
    token: wiring.gitHubToken,
    async session(id) {
      const session = await wiring.state.getSession(id);
      if (!session) return null;
      return {
        title: session.title,
        busy: wiring.hasActiveRun(id),
        outcome: sessionOutcome(session, wiring.state.getLatestRun(id)),
      };
    },
    issue: wiring.resolveIssue,
    goal: async (personaId, goal) =>
      (await wiring.goals().require({ goal, personaId })).issueId,
    async onWaiting(wait) {
      if (!wait.goalIssueId) return;
      await wiring
        .goals()
        .progress(
          wait.goalIssueId,
          (goal) =>
            goal.phase === "active"
              ? { phase: "waiting_event", waitingFor: waitLabel(wait) }
              : null,
          actorFor(wait.personaId),
        );
    },
    async onEnded(wait, verdict) {
      if (wait.status === "expired") wiring.onExpired(wait.personaId);
      if (!wait.goalIssueId) return;
      const open = service.openFor(wait.goalIssueId);
      await wiring.goals().progress(
        wait.goalIssueId,
        (goal) => ({
          ...(wait.checkId &&
          verdict?.kind === "success" &&
          goal.checks.some((check) => check.id === wait.checkId)
            ? {
                checks: mergeGoalChecks(goal.checks, [
                  {
                    id: wait.checkId,
                    state: "done",
                    result: `${wait.title}: ${verdict.summary}`,
                  },
                ]),
              }
            : {}),
          ...(goal.phase === "waiting_event"
            ? open[0]
              ? { waitingFor: waitLabel(open[0]) }
              : { phase: "active" as const, waitingFor: null }
            : {}),
        }),
        actorFor(wait.personaId),
      );
    },
    async resume(wait, failure) {
      if (!wait.resumeSessionId) return false;
      try {
        await wiring.delegations().send({
          personaId: wait.personaId,
          sessionId: wait.resumeSessionId,
          message: [
            `${wait.title}: ${failure}`,
            "Find out why, fix it, and push to the same pull request. The checks are watched, so do not wait for them. If you cannot fix it, say what you found.",
          ].join("\n"),
        });
        return true;
      } catch (error) {
        logDaemonDiagnostic("warn", "wait.resumeFailed", {
          waitId: wait.id,
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
    async wake(wait, key, content) {
      const persona = wiring.state.data.personalAgents.getById(wait.personaId);
      if (!persona) return;
      const origin = {
        kind: "followUp" as const,
        followUpId: wait.id,
        note: waitLabel(wait),
        dueAt: new Date().toISOString(),
      };
      if (wiring.background.handles(persona.id)) {
        if (wiring.background.knows(key)) return;
        wiring.background.add({
          id: key,
          personaId: persona.id,
          urgent: false,
          content,
          origin,
          goalIssueId: wait.goalIssueId,
        });
        return;
      }
      await wiring.submit({
        sessionId: persona.homeSessionId,
        messageId: key,
        content,
        origin,
        delivery: "queue-after-run",
      });
    },
    async requestSignIn(wait: AssistantWait) {
      const persona = wiring.state.data.personalAgents.getById(wait.personaId);
      if (!persona) return;
      wiring.requests().create({
        sessionId: persona.homeSessionId,
        kind: "sign-in",
        key: SIGN_IN_KEY,
        title: "Sign in to GitHub",
        detail: `I cannot read ${wait.target}. Connect a GitHub account that can see it under Applications and let me use it; then mark this as done.`,
        background: true,
      });
    },
    announceChanged: wiring.announceChanged,
  });
  return service;
}
