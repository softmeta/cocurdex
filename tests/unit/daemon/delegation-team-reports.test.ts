import type { CocurdexDaemonService } from "@cocurdex/daemon/internal/service";
import {
  AGENT_RUN_LIMITS_SETTING_KEY,
  type RoutineReport,
} from "@cocurdex/shared";
import { describe, expect, it, vi } from "vitest";
import { createService, scriptRuntime, type Turn } from "./team-test-harness";

const WAIT = { timeout: 10_000 };

async function setUp() {
  const { service } = await createService();
  const runtime = scriptRuntime(service);
  const role = await service.saveAgentRole({
    name: "Coach",
    agentId: "pi",
    providerId: null,
    modelId: null,
    modelName: null,
    permissionMode: null,
    sessionModeId: null,
    reasoningEffort: null,
    serviceTier: null,
    fastMode: null,
    thinkingLevel: null,
    openCodeAgent: null,
    openCodeVariant: null,
  });
  const lead = await service.state.getSession("lead");
  if (!lead) throw new Error("No lead session");
  await service.state.saveSession({ ...lead, id: "home", title: "Coach" });
  service.state.data.delegations.insert({
    workSessionId: "lead",
    personaId: role.id,
    requesterSessionId: "home",
    teamTemplateId: null,
    createdAt: new Date().toISOString(),
    remote: null,
  });
  const turns = (sessionId: string) =>
    runtime.turns.filter((turn) => turn.payload.session.id === sessionId);
  const turn = (sessionId: string, index = 0) =>
    vi.waitFor(() => {
      const found = turns(sessionId)[index];
      if (!found) throw new Error(`No turn ${index} for ${sessionId}`);
      return found;
    }, WAIT);
  const reports = async () =>
    (await service.state.listMessagesBySessionId("home")).filter(
      (message) => message.origin?.kind === "delegation",
    );
  const finishLead = (
    leadTurn: Turn,
    report: RoutineReport["status"],
    text: string,
  ) => {
    service.delegations.recordReport("lead", {
      status: report,
      summary: text,
      question: report === "needs_you" ? "Which one?" : null,
    });
    leadTurn.finish(text);
  };
  return {
    service,
    turn,
    reports,
    finishLead,
    async dispose() {
      for (const item of runtime.turns) item.finish("cleanup");
      await service.shutdown();
    },
  };
}

async function startTeam(service: CocurdexDaemonService) {
  await service.sendSessionMessage({
    sessionId: "lead",
    messageId: "task",
    content: "Ship the release",
    origin: { kind: "peer", sessionId: "home", sessionTitle: "Coach" },
  });
  const alpha = await service.team.spawn("lead", {
    name: "alpha",
    prompt: "Build",
  });
  const beta = await service.team.spawn("lead", {
    name: "beta",
    prompt: "Review",
  });
  return { alpha: alpha.sessionId, beta: beta.sessionId };
}

const idle = (service: CocurdexDaemonService, sessionId: string) =>
  vi.waitFor(
    () => expect(service.runs.hasActiveRun(sessionId)).toBe(false),
    WAIT,
  );

describe("reports of delegated work that leads a team", () => {
  it("reports once, with the result the lead sums up after every teammate is done", async () => {
    const { service, turn, reports, finishLead, dispose } = await setUp();
    try {
      const { alpha, beta } = await startTeam(service);
      finishLead(await turn("lead"), "ready", "Waiting for both");
      await idle(service, "lead");
      (await turn(alpha)).finish("Built");
      finishLead(await turn("lead", 1), "ready", "Build is in");
      await idle(service, "lead");
      (await turn(beta)).finish("Reviewed");
      finishLead(await turn("lead", 2), "ready", "Release shipped");

      await vi.waitFor(
        async () => expect(await reports()).toHaveLength(1),
        WAIT,
      );
      const [report] = await reports();
      expect(report?.content).toContain("Summary: Release shipped");
      expect(report?.origin).toMatchObject({ outcome: "ready" });
    } finally {
      await dispose();
    }
  });

  it("reports at once when the lead needs the user, though teammates still work", async () => {
    const { service, turn, reports, finishLead, dispose } = await setUp();
    try {
      await startTeam(service);
      finishLead(await turn("lead"), "needs_you", "Two ways to ship");

      await vi.waitFor(
        async () =>
          expect((await reports()).map((item) => item.origin)).toEqual([
            expect.objectContaining({ outcome: "needs_you" }),
          ]),
        WAIT,
      );
    } finally {
      await dispose();
    }
  });

  it("delivers what the lead left when it does not wake after its last teammate", async () => {
    const { service, turn, reports, finishLead, dispose } = await setUp();
    try {
      const { alpha, beta } = await startTeam(service);
      finishLead(await turn("lead"), "ready", "Delegated to the team");
      await idle(service, "lead");
      await service.team.stopMember(
        (await service.team.teamIdForSession("lead")) ?? "",
        alpha,
        { force: true },
      );
      expect(await reports()).toEqual([]);
      await service.team.stopMember(
        (await service.team.teamIdForSession("lead")) ?? "",
        beta,
        { force: true },
      );

      await vi.waitFor(
        async () => expect(await reports()).toHaveLength(1),
        WAIT,
      );
      const [report] = await reports();
      expect(report?.content).toContain("Summary: Delegated to the team");
      expect(service.runs.hasActiveRun("lead")).toBe(false);
    } finally {
      await dispose();
    }
  });

  it("delivers the lead's result when its last teammate is stopped before it starts", async () => {
    const { service, turn, reports, finishLead, dispose } = await setUp();
    try {
      const lead = await service.state.getSession("lead");
      if (!lead) throw new Error("No lead session");
      await service.state.saveSession({ ...lead, id: "mine", title: "Mine" });
      await service.sendSessionMessage({
        sessionId: "lead",
        messageId: "task",
        content: "Ship the release",
        origin: { kind: "peer", sessionId: "home", sessionTitle: "Coach" },
      });
      await service.sendSessionMessage({
        sessionId: "mine",
        messageId: "typed",
        content: "Something else",
      });
      await service.settings.setValue({
        key: AGENT_RUN_LIMITS_SETTING_KEY,
        value: {
          maxConcurrentRuns: 1,
          maxConcurrentRunsPerAgent: 1,
          delegatedRunTimeoutMinutes: 60,
        },
        workspaceId: "workspace-1",
      });
      const alpha = await service.team.spawn("lead", {
        name: "alpha",
        prompt: "Build",
      });
      finishLead(await turn("lead"), "ready", "Delegated to the team");
      await idle(service, "lead");
      expect(service.runs.hasActiveRun(alpha.sessionId)).toBe(false);
      expect(await reports()).toEqual([]);

      await service.team.stopMember(
        (await service.team.teamIdForSession("lead")) ?? "",
        alpha.sessionId,
        { force: true },
      );

      await vi.waitFor(
        async () => expect(await reports()).toHaveLength(1),
        WAIT,
      );
    } finally {
      await dispose();
    }
  });
});
