import v8, { getHeapSnapshot } from "node:v8";
import vm from "node:vm";
import type { AgentAdapter, AgentSession } from "@cocurdex/agent-core";
import { createRemoteDeltaBatcher } from "@cocurdex/daemon/internal/remote-delta-batcher";
import { AgentRuntimeManager } from "@cocurdex/daemon/internal/runtime";
import type {
  AgentEvent,
  MessageRecord,
  SessionRecord,
} from "@cocurdex/shared";
import { describe, expect, it } from "vitest";

const WARMUP_ROUNDS = 12;
const MEASURED_ROUNDS = 8;

function forceGc() {
  v8.setFlagsFromString("--expose-gc");
  const runGc = vm.runInNewContext("gc") as () => void;
  runGc();
}

async function settledGc() {
  for (let round = 0; round < 3; round += 1) {
    forceGc();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function objectCounts(): Promise<Map<string, number>> {
  await settledGc();
  let text = "";
  for await (const chunk of getHeapSnapshot()) text += chunk;
  const snapshot = JSON.parse(text) as {
    readonly snapshot: {
      readonly meta: {
        readonly node_fields: string[];
        readonly node_types: [string[]];
      };
    };
    readonly nodes: number[];
    readonly strings: string[];
  };
  const {
    node_fields: fields,
    node_types: [types],
  } = snapshot.snapshot.meta;
  const typeAt = fields.indexOf("type");
  const nameAt = fields.indexOf("name");
  const counts = new Map<string, number>();
  for (let node = 0; node < snapshot.nodes.length; node += fields.length) {
    const type = types[snapshot.nodes[node + typeAt] ?? 0] ?? "";
    const name = snapshot.strings[snapshot.nodes[node + nameAt] ?? 0] ?? "";
    if (
      (type !== "object" && type !== "array" && type !== "closure") ||
      name.startsWith("(")
    ) {
      continue;
    }
    const kind = `${type}:${name}`;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return counts;
}

class RetainedSessionProbe implements AgentSession {
  readonly payload = new Uint8Array(4096);

  constructor(
    private readonly sessionId: string,
    private readonly onEvent: (event: AgentEvent) => void,
  ) {}

  async sendMessage(): Promise<MessageRecord> {
    this.onEvent({
      type: "message.delta",
      sessionId: this.sessionId,
      messageId: `${this.sessionId}-reply`,
      role: "assistant",
      kind: "response",
      delta: "chunk-1 ",
      createdAt: "2026-12-02T00:00:01.000Z",
    });
    this.onEvent({
      type: "message.delta",
      sessionId: this.sessionId,
      messageId: `${this.sessionId}-reply`,
      role: "assistant",
      kind: "response",
      delta: "chunk-2",
      createdAt: "2026-12-02T00:00:01.000Z",
    });
    return {
      id: `${this.sessionId}-reply`,
      sessionId: this.sessionId,
      role: "assistant",
      content: "chunk-1 chunk-2",
      attachments: [],
      createdAt: "2026-12-02T00:00:01.000Z",
    };
  }

  stop() {}
  dispose() {}
}

function sessionRecord(id: string): SessionRecord {
  return {
    id,
    workspaceId: "workspace-1",
    parentSessionId: null,
    agentType: "pi",
    title: `Session ${id}`,
    status: "idle",
    writeMode: "read-only",
    sessionModeId: null,
    createdAt: "2026-12-02T00:00:00.000Z",
    lastMessageAt: null,
    updatedAt: "2026-12-02T00:00:00.000Z",
  };
}

describe("daemon runtime retention", { timeout: 30_000 }, () => {
  it("releases disposed session runtimes and remote delta batchers without leaking objects across rounds", async () => {
    const originalPrepareStackTrace = Error.prepareStackTrace;
    Reflect.deleteProperty(Error, "prepareStackTrace");
    const refs: WeakRef<object>[] = [];
    const manager = new AgentRuntimeManager({
      broadcastAgentEvent: () => undefined,
      createAdapter: (): AgentAdapter => ({
        getDescriptor() {
          throw new Error("unused");
        },
        runsInProcess: true,
        createSession(payload, onEvent) {
          const probe = new RetainedSessionProbe(payload.session.id, onEvent);
          refs.push(new WeakRef(probe));
          return probe;
        },
      }),
    });

    const persistence = { providerSession: null, onProviderSessionUpdate() {} };

    async function runRound(round: number) {
      const sessionId = `session-${round}`;
      const batcher = createRemoteDeltaBatcher(() => undefined, 50);
      refs.push(new WeakRef(batcher));
      batcher.send({
        type: "daemon.event",
        event: {
          type: "message.delta",
          sessionId,
          messageId: `${sessionId}-m`,
          kind: "response",
          delta: "hello",
        },
      });
      await manager.sendSessionMessage(
        {
          session: sessionRecord(sessionId),
          workspaceRootPath: "/workspace",
          messageId: `${sessionId}-u`,
          content: "ping",
        },
        { ...persistence, history: [] },
      );
      await manager.flushEvents();
      await manager.disposeSessionRuntime(sessionId);
      batcher.close();
    }

    try {
      for (let round = 0; round < WARMUP_ROUNDS; round += 1) {
        await runRound(round);
      }
      refs.length = 0;

      const before = await objectCounts();
      for (let round = 0; round < MEASURED_ROUNDS; round += 1) {
        await runRound(WARMUP_ROUNDS + round);
      }
      const after = await objectCounts();

      const surviving = refs.filter((ref) => ref.deref() !== undefined).length;
      expect(surviving).toBe(0);

      const retainedProbes =
        (after.get("object:RetainedSessionProbe") ?? 0) -
        (before.get("object:RetainedSessionProbe") ?? 0);
      expect(retainedProbes).toBe(0);
    } finally {
      if (originalPrepareStackTrace !== undefined) {
        Error.prepareStackTrace = originalPrepareStackTrace;
      }
      await manager.shutdown();
    }
  });
});
