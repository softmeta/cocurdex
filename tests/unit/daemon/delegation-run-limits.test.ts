import type { CocurdexDaemonService } from "@cocurdex/daemon/internal/service";
import { AGENT_RUN_LIMITS_SETTING_KEY } from "@cocurdex/shared";
import { describe, expect, it, vi } from "vitest";
import { createService, scriptRuntime } from "./team-test-harness";

const WAIT = { timeout: 10_000 };

async function addWork(service: CocurdexDaemonService, ids: string[]) {
  const session = await service.state.getSession("lead");
  if (!session) throw new Error("No session to copy");
  for (const id of ids) {
    await service.state.saveSession({ ...session, id, title: id });
    service.state.data.delegations.insert({
      workSessionId: id,
      personaId: "coach",
      requesterSessionId: "home",
      teamTemplateId: null,
      createdAt: new Date().toISOString(),
      remote: null,
    });
  }
}

function brief(
  service: CocurdexDaemonService,
  sessionId: string,
  content = "Do it",
) {
  return service.sendSessionMessage({
    sessionId,
    messageId: crypto.randomUUID(),
    content,
    origin: { kind: "peer", sessionId: "home", sessionTitle: "Coach" },
  });
}

async function setUp(ids: string[], limit: number) {
  const { service, root } = await createService();
  await service.settings.setValue({
    key: AGENT_RUN_LIMITS_SETTING_KEY,
    value: {
      maxConcurrentRuns: 8,
      maxConcurrentRunsPerAgent: limit,
      delegatedRunTimeoutMinutes: 60,
    },
    workspaceId: "workspace-1",
  });
  await addWork(service, ids);
  return { service, root };
}

const running = (service: CocurdexDaemonService) =>
  service.runs.activeRuns().map((run) => run.sessionId);

describe("run limits of work an assistant delegated", () => {
  it("runs up to the limit and starts the rest in order as slots free", async () => {
    const ids = ["w1", "w2", "w3", "w4", "w5"];
    const { service } = await setUp(ids, 2);
    const runtime = scriptRuntime(service);
    try {
      await Promise.all(ids.map((id) => brief(service, id)));

      expect(running(service)).toHaveLength(2);
      const started = [...running(service)];
      while (started.length < ids.length) {
        const [done] = running(service);
        (await runtime.turnFor(done)).finish("Done");
        await vi.waitFor(() => {
          const fresh = running(service).filter((id) => !started.includes(id));
          expect(fresh).toHaveLength(1);
          started.push(...fresh);
        }, WAIT);
        expect(running(service)).toHaveLength(2);
      }
      expect(started.slice(2)).toEqual(
        ids.filter((id) => !started.slice(0, 2).includes(id)),
      );
    } finally {
      for (const turn of runtime.turns) turn.finish("cleanup");
      await service.shutdown();
    }
  });

  it("runs what the user writes at once, past the limit", async () => {
    const { service } = await setUp(["w1", "w2"], 1);
    const runtime = scriptRuntime(service);
    try {
      await brief(service, "w1");
      await service.sendSessionMessage({
        sessionId: "w2",
        messageId: "typed",
        content: "I will do this one",
      });

      expect(running(service).sort()).toEqual(["w1", "w2"]);
    } finally {
      for (const turn of runtime.turns) turn.finish("cleanup");
      await service.shutdown();
    }
  });

  it("keeps instructions to waiting work in order", async () => {
    const { service } = await setUp(["w1", "w2"], 1);
    const runtime = scriptRuntime(service);
    try {
      await brief(service, "w1");
      await brief(service, "w2", "First");
      (await runtime.turnFor("w1")).finish("Done");
      await brief(service, "w2", "Second").catch(() => undefined);

      const first = await runtime.turnFor("w2");
      expect(first.payload.content).toContain("First");
    } finally {
      for (const turn of runtime.turns) turn.finish("cleanup");
      await service.shutdown();
    }
  });

  it("drops a waiting instruction once the user takes the session over", async () => {
    const { service } = await setUp(["w1", "w2"], 1);
    const runtime = scriptRuntime(service);
    try {
      await brief(service, "w1");
      await brief(service, "w2", "Update the changelog");
      await service.sendSessionMessage({
        sessionId: "w2",
        messageId: "typed",
        content: "Leave the changelog alone",
      });
      (await runtime.turnFor("w1")).finish("Done");
      (await runtime.turnFor("w2")).finish("Left alone");

      await vi.waitFor(() => expect(running(service)).toEqual([]), WAIT);
      expect(await service.state.listQueuedAgentInputs("w2")).toEqual([]);
      expect(
        runtime.turns.filter((turn) => turn.payload.session.id === "w2"),
      ).toHaveLength(1);
      const kept = await service.state.listMessagesBySessionId("w2");
      expect(kept.map((message) => message.content)).toContain(
        "Update the changelog",
      );
    } finally {
      for (const turn of runtime.turns) turn.finish("cleanup");
      await service.shutdown();
    }
  });

  it.each([
    [
      "the assistant stops it",
      (service: CocurdexDaemonService) =>
        service.delegations.stop({ personaId: "coach", sessionId: "w2" }),
    ],
    [
      "the assistant is deleted",
      (service: CocurdexDaemonService) =>
        service.delegations.forgetPersona("coach"),
    ],
  ])(
    "never starts waiting work after %s, even after a restart",
    async (_, stop) => {
      const { service, root } = await setUp(["w1", "w2"], 1);
      const before = scriptRuntime(service);
      await service.sendSessionMessage({
        sessionId: "w1",
        messageId: "typed",
        content: "Mine",
      });
      await brief(service, "w2");
      await stop(service);
      expect(await service.state.listQueuedAgentInputs("w2")).toEqual([]);
      (await before.turnFor("w1")).finish("Done");
      await vi.waitFor(() => expect(running(service)).toEqual([]), WAIT);
      await service.shutdown();

      const { service: restarted } = await createService(root);
      const runtime = scriptRuntime(restarted);
      try {
        await restarted.startBackgroundRecovery();
        expect(runtime.turns).toEqual([]);
      } finally {
        await restarted.shutdown();
      }
    },
  );

  it("refuses to archive work that waits for a slot", async () => {
    const { service } = await setUp(["w1", "w2"], 1);
    const runtime = scriptRuntime(service);
    try {
      await brief(service, "w1");
      await brief(service, "w2");
      await expect(
        service.delegations.archive({ personaId: "coach", sessionId: "w2" }),
      ).rejects.toMatchObject({ reason: "delegation.workBusy" });
    } finally {
      for (const turn of runtime.turns) turn.finish("cleanup");
      await service.shutdown();
    }
  });

  it("puts waiting work back in line after a restart", async () => {
    const { service, root } = await setUp(["w1", "w2"], 1);
    const before = scriptRuntime(service);
    await brief(service, "w1");
    await brief(service, "w2", "Still wanted");
    expect(running(service)).toEqual(["w1"]);
    for (const turn of before.turns) turn.finish("Done");
    await service.shutdown();

    const { service: restarted } = await createService(root);
    const runtime = scriptRuntime(restarted);
    try {
      restarted.startBackgroundRecovery();
      const turn = await runtime.turnFor("w2");
      expect(turn.payload.content).toContain("Still wanted");
    } finally {
      for (const turn of runtime.turns) turn.finish("cleanup");
      await restarted.shutdown();
    }
  });
});
