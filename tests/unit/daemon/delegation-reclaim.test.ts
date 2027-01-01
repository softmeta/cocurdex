import type { CocurdexDaemonService } from "@cocurdex/daemon/internal/service";
import type { MessageOrigin } from "@cocurdex/shared";
import { describe, expect, it, vi } from "vitest";
import { createService, scriptRuntime } from "./team-test-harness";

const WAIT = { timeout: 10_000 };
const PERSONA = "coach";

async function setUp() {
  const { service } = await createService();
  const runtime = scriptRuntime(service);
  const work = await service.state.getSession("lead");
  if (!work) throw new Error("No work session");
  await service.state.saveSession({ ...work, id: "home", title: "Coach" });
  service.state.data.delegations.insert({
    workSessionId: work.id,
    personaId: PERSONA,
    requesterSessionId: "home",
    teamTemplateId: null,
    createdAt: new Date().toISOString(),
    remote: null,
  });
  vi.spyOn(service.state.data.personalAgents, "getById").mockReturnValue({
    id: PERSONA,
    roleId: "role",
    homeSessionId: "home",
  } as ReturnType<typeof service.state.data.personalAgents.getById>);
  return { service, runtime };
}

function say(
  service: CocurdexDaemonService,
  sessionId: string,
  content: string,
  origin?: MessageOrigin,
) {
  return service.sendSessionMessage({
    sessionId,
    messageId: crypto.randomUUID(),
    content,
    ...(origin ? { origin } : {}),
  });
}

describe("reclaiming work the user took over", () => {
  it("needs a turn the user started and an idle session", async () => {
    const { service, runtime } = await setUp();
    const reclaim = () =>
      service.delegations.send(
        { personaId: PERSONA, sessionId: "lead", message: "Support Safari" },
        { reclaimFrom: "home" },
      );
    const finish = async (sessionId: string) => {
      const turn = runtime.turns
        .filter((item) => item.payload.session.id === sessionId)
        .at(-1);
      turn?.finish("Done");
      await vi.waitFor(
        () => expect(service.runs.hasActiveRun(sessionId)).toBe(false),
        WAIT,
      );
    };
    const turnCount = (sessionId: string, count: number) =>
      vi.waitFor(
        () =>
          expect(
            runtime.turns.filter(
              (item) => item.payload.session.id === sessionId,
            ),
          ).toHaveLength(count),
        WAIT,
      );
    vi.spyOn(service.delegations, "onAgentEvent").mockResolvedValue();
    try {
      await say(service, "lead", "I will take it from here");
      await turnCount("lead", 1);

      await say(service, "home", "Look at the work", {
        kind: "peer",
        sessionId: "elsewhere",
        sessionTitle: "Another agent",
      });
      await turnCount("home", 1);
      await expect(reclaim()).rejects.toMatchObject({
        reason: "delegation.reclaimNeedsUser",
      });
      await finish("home");

      await say(service, "home", "Carry on with the login work");
      await turnCount("home", 2);
      await expect(reclaim()).rejects.toMatchObject({
        reason: "delegation.workBusy",
      });
      await finish("lead");
      await expect(reclaim()).resolves.toMatchObject({ userTookOver: false });
      await turnCount("lead", 2);

      await service.sendSessionMessage({
        sessionId: "lead",
        messageId: "typed-on-a-slow-clock",
        content: "I will finish this myself",
        createdAt: "2020-01-01T00:00:00.000Z",
        delivery: "queue-after-run",
      });
      await expect(
        service.delegations.stop({ personaId: PERSONA, sessionId: "lead" }),
      ).rejects.toMatchObject({ reason: "delegation.workTakenOver" });
    } finally {
      for (const turn of runtime.turns) turn.finish("cleanup");
      await service.shutdown();
    }
  });
});
