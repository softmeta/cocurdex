import { existsSync } from "node:fs";
import path from "node:path";
import { requestDaemon } from "@cocurdex/daemon/client";
import type {
  AgentRequestRecord,
  AgentRoleRecord,
  AssistantGoalRecord,
  AssistantWait,
  DelegatedWorkRecord,
  MessageRecord,
  PersonalAgentRecord,
  WorkspaceRecord,
} from "@cocurdex/shared";
import { createTempDirs } from "@cocurdex/test-fixtures/temp-dirs";
import { saveStubProvider } from "@cocurdex/test-harness/helpers/chat-session";
import { spawnDaemon } from "@cocurdex/test-harness/helpers/daemon-process";
import { startStubLlmServer } from "@cocurdex/test-harness/helpers/llm-stub";
import { trustWorkspaces } from "@cocurdex/test-harness/helpers/workspace-trust";
import { afterAll, describe, expect, it } from "vitest";
import { runCli } from "./helpers/cli";

const tempDirs = createTempDirs();

afterAll(() => tempDirs.cleanup());

type Daemon = Awaited<ReturnType<typeof spawnDaemon>>;

async function eventually<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  timeoutMs = 20_000,
) {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!accept(value)) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out; last value: ${JSON.stringify(value)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    value = await read();
  }
  return value;
}

async function saveModel(daemon: Daemon, providerId = "e2e-stub") {
  const now = new Date().toISOString();
  await requestDaemon(
    "provider.model.save",
    {
      model: {
        providerId,
        modelId: "e2e-agent-model",
        name: "e2e-agent-model",
        api: "openai-completions",
        enabled: true,
        source: "manual",
        capabilities: ["chat", "agent"],
        createdAt: now,
        updatedAt: now,
      },
    },
    daemon.options,
  );
}

function saveRole(daemon: Daemon, name: string, providerId = "e2e-stub") {
  return requestDaemon(
    "agentRole.save",
    {
      name,
      agentId: "pi",
      providerId,
      modelId: "e2e-agent-model",
      modelName: "e2e-agent-model",
      permissionMode: null,
      sessionModeId: null,
      reasoningEffort: null,
      serviceTier: null,
      fastMode: null,
      thinkingLevel: null,
      openCodeAgent: null,
      openCodeVariant: null,
    },
    daemon.options,
  );
}

async function setUp() {
  const stub = await startStubLlmServer();
  const daemon = await spawnDaemon();
  await saveStubProvider(daemon, stub);
  await saveModel(daemon);
  const now = new Date().toISOString();
  const workspace: WorkspaceRecord = {
    id: "e2e-shop",
    name: "Shop",
    rootPaths: [tempDirs.createSync("cocurdex-e2e-delegate-")],
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    sortOrder: 1000,
  };
  await requestDaemon("workspace.save", { workspace }, daemon.options);
  await trustWorkspaces(daemon.options);
  const builder: AgentRoleRecord = await saveRole(daemon, "Builder");
  const run = (args: string[]) =>
    runCli([...args, "--json"], { userDataPath: daemon.userDataPath });
  const cli = async <T>(args: string[]) => {
    const result = await run(args);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    return JSON.parse(result.stdout) as T;
  };
  const createPersona = (name: string) =>
    cli<PersonalAgentRecord>([
      "persona",
      "create",
      "--name",
      name,
      "--provider",
      "e2e-stub",
      "--model",
      "e2e-agent-model",
    ]);
  const messages = async (sessionId: string): Promise<MessageRecord[]> =>
    (await requestDaemon("session.snapshot", { sessionId }, daemon.options))
      ?.messages ?? [];
  return {
    stub,
    daemon,
    builder,
    workspace,
    run,
    cli,
    createPersona,
    messages,
    async dispose() {
      await daemon.dispose();
      await stub.close();
    },
  };
}

describe("delegated work", () => {
  it("delegates from the assistant thread and wakes it with the result", async () => {
    const { stub, builder, cli, createPersona, messages, dispose } =
      await setUp();
    try {
      const coach = await createPersona("Coach");
      await cli(["persona", "update", "Coach", "--background", "off"]);
      stub.plan = {
        kind: "script",
        turns: [
          {
            toolCalls: [
              {
                name: "work_start",
                arguments: {
                  workspace: "Shop",
                  prompt: "Fix the checkout bug",
                  title: "Fix checkout",
                  agentRole: "Builder",
                },
              },
            ],
          },
          { text: ["Checkout fixed"] },
          { text: ["Checkout fixed"] },
          { text: ["Checkout fixed"] },
        ],
      };
      await cli([
        "persona",
        "send",
        "Coach",
        "Fix the checkout bug in Shop",
        "--wait",
      ]);

      const [work] = await eventually(
        () => cli<DelegatedWorkRecord[]>(["persona", "work", "list", "Coach"]),
        (works) => works[0]?.state === "completed",
      );
      expect(work).toMatchObject({
        personaId: coach.id,
        title: "Fix checkout",
        workspaceId: "e2e-shop",
        workspaceName: "Shop",
        agentType: "pi",
        agentRoleId: builder.id,
      });

      const [briefing] = await messages(work.sessionId);
      expect(briefing).toMatchObject({
        role: "user",
        origin: { kind: "peer", sessionId: coach.homeSessionId },
      });
      expect(briefing.content).toContain("Fix the checkout bug");
      expect(briefing.content).toContain("> Fix the checkout bug in Shop");

      const thread = await eventually(
        () => messages(coach.homeSessionId),
        (items) => {
          const report = items.findIndex(
            (item) =>
              item.role === "user" &&
              item.origin?.kind === "delegation" &&
              item.origin.sessionId === work.sessionId,
          );
          return (
            report >= 0 &&
            items
              .slice(report + 1)
              .some(
                (item) => item.role === "assistant" && item.kind === "response",
              )
          );
        },
      );
      const report = thread.find(
        (item) =>
          item.origin?.kind === "delegation" &&
          item.origin.sessionId === work.sessionId,
      );
      expect(report?.origin).toMatchObject({ outcome: "finished" });
      expect(report?.content).toContain('Work session "Fix checkout"');
      expect(report?.content).toContain("Checkout fixed");

      stub.plan = { kind: "stream", chunks: ["It is done"] };
      await cli(["persona", "send", "Coach", "How is checkout?", "--wait"]);
      const asked = stub.requests
        .map((request) => JSON.stringify(request.body.messages))
        .findLast((text) => text.includes("How is checkout?"));
      expect(asked).toMatch(
        new RegExp(
          `<assistant_state [^]*\\[${work.sessionId}\\] Fix checkout[^]*</assistant_state>[^]*How is checkout\\?`,
        ),
      );
      const stored = (await messages(coach.homeSessionId)).filter((item) =>
        item.content.includes("How is checkout?"),
      );
      expect(stored.map((item) => item.content)).toEqual(["How is checkout?"]);
    } finally {
      await dispose();
    }
  });

  it("keeps inspect work from changing files and refuses a base that does not exist", async () => {
    const {
      stub,
      daemon,
      workspace,
      run,
      cli,
      createPersona,
      messages,
      dispose,
    } = await setUp();
    try {
      const coach = await createPersona("Coach");
      await cli(["persona", "update", "Coach", "--background", "off"]);
      const target = path.join(workspace.rootPaths[0] ?? "", "changed.txt");
      const write = {
        name: "write",
        arguments: { path: target, content: "changed" },
      };
      stub.plan = {
        kind: "script",
        turns: [
          { toolCalls: [write] },
          { text: ["Rounded per line"] },
          { text: ["Rounded per line"] },
        ],
      };
      await cli([
        "persona",
        "work",
        "start",
        "Coach",
        "--workspace",
        "Shop",
        "--prompt",
        "Explain how totals are rounded",
        "--role",
        "Builder",
        "--mode",
        "inspect",
        "--user-words",
        "Why are totals one cent off?",
        "--next-step",
        "Tell the user which file decides it",
      ]);
      const [work] = await eventually(
        () => cli<DelegatedWorkRecord[]>(["persona", "work", "list", "Coach"]),
        (works) => works[0]?.state === "completed",
      );
      expect(existsSync(target)).toBe(false);
      const [briefing] = await messages(work.sessionId);
      expect(briefing.content).toContain("> Why are totals one cent off?");
      const thread = await eventually(
        () => messages(coach.homeSessionId),
        (items) => items.some((item) => item.origin?.kind === "delegation"),
      );
      expect(
        thread.find((item) => item.origin?.kind === "delegation")?.content,
      ).toContain("Tell the user which file decides it");

      const sessionsBefore = await requestDaemon(
        "session.list",
        daemon.options,
      );
      const missingBase = await run([
        "persona",
        "work",
        "start",
        "Coach",
        "--workspace",
        "Shop",
        "--prompt",
        "x",
        "--role",
        "Builder",
        "--base",
        "no-such-branch",
      ]);
      expect(missingBase.code).not.toBe(0);
      expect(await requestDaemon("session.list", daemon.options)).toHaveLength(
        sessionsBefore.length,
      );
    } finally {
      await dispose();
    }
  });

  it("keeps several sessions, their checks, and the user's feedback in one goal", async () => {
    const {
      stub,
      daemon,
      workspace,
      run,
      cli,
      createPersona,
      messages,
      dispose,
    } = await setUp();
    try {
      await createPersona("Coach");
      const start = (...args: string[]) =>
        cli<DelegatedWorkRecord>([
          "persona",
          "work",
          "start",
          "Coach",
          "--workspace",
          "Shop",
          "--role",
          "Builder",
          ...args,
        ]);
      const goalOf = (ref: string) =>
        cli<AssistantGoalRecord>(["persona", "goal", "show", ref]);
      const report = (input: Record<string, unknown>) => ({
        toolCalls: [{ name: "work_report", arguments: input }],
      });
      const done = { text: ["Done"] };

      stub.plan = { kind: "stream", chunks: ["Looked around"] };
      const first = await start(
        "--prompt",
        "Find why totals are off",
        "--title",
        "Totals are off",
      );
      const ref = first.goal?.identifier ?? "";
      expect(first.goal?.title).toBe("Totals are off");
      await eventually(
        () => goalOf(ref),
        (goal) => goal.work[0]?.state === "completed",
      );
      await cli([
        "persona",
        "goal",
        "update",
        ref,
        "--checks",
        '["Run the totals tests"]',
      ]);

      stub.plan = {
        kind: "script",
        turns: [
          {
            toolCalls: [
              {
                name: "write",
                arguments: {
                  path: path.join(workspace.rootPaths[0] ?? "", "totals.txt"),
                  content: "fixed",
                },
              },
            ],
          },
          report({
            status: "ready",
            summary: "Totals fixed",
            checks: [{ id: "c1", state: "done", result: "12 tests passed" }],
          }),
          done,
          done,
        ],
      };
      const second = await start(
        "--prompt",
        "Fix it",
        "--from",
        first.sessionId,
      );
      expect(second.goal?.identifier).toBe(ref);
      const reviewed = await eventually(
        () => goalOf(ref),
        (goal) => goal.phase === "review",
      );
      expect(reviewed).toMatchObject({
        conclusion: "Totals fixed",
        checks: [{ id: "c1", state: "done", result: "12 tests passed" }],
      });
      expect(reviewed.work.map((work) => work.sessionId)).toEqual([
        second.sessionId,
        first.sessionId,
      ]);
      expect(
        await cli<AssistantGoalRecord[]>(["persona", "goal", "list", "Coach"]),
      ).toHaveLength(1);

      stub.plan = { kind: "stream", chunks: ["Changing it"] };
      const reopened = await cli<AssistantGoalRecord>([
        "persona",
        "goal",
        "reopen",
        ref,
        "--feedback",
        "Round per order instead",
      ]);
      expect(reopened.phase).toBe("active");
      expect(
        (await messages(second.sessionId)).some(
          (message) =>
            message.role === "user" &&
            message.content.includes("Round per order instead"),
        ),
      ).toBe(true);

      await requestDaemon(
        "issue.update",
        { viewId: "project", id: reopened.issueId, status: "done" },
        daemon.options,
      );
      expect((await goalOf(ref)).phase).toBe("done");
      const accepted = await run(["persona", "goal", "drop", ref]);
      expect(accepted.code).not.toBe(0);
    } finally {
      await dispose();
    }
  });

  it("starts a queued issue by itself once the queue is not paused", async () => {
    const { stub, cli, createPersona, dispose } = await setUp();
    try {
      await createPersona("Coach");
      stub.plan = { kind: "hang" };
      await cli(["persona", "queue", "pause"]);
      const issue = await cli<{ identifier: string }>([
        "issue",
        "create",
        "--title",
        "Add a footer",
      ]);
      await cli([
        "persona",
        "goal",
        "queue",
        "Coach",
        "--issue",
        issue.identifier,
        "--workspace",
        "Shop",
        "--role",
        "Builder",
      ]);
      const goal = () =>
        cli<AssistantGoalRecord>(["persona", "goal", "show", issue.identifier]);
      const held = await eventually(goal, (item) => item.hold !== null);
      expect(held).toMatchObject({
        phase: "queued",
        hold: { reason: "paused" },
        work: [],
      });

      await cli(["persona", "queue", "resume"]);
      const started = await eventually(goal, (item) => item.work.length > 0);
      expect(started).toMatchObject({
        phase: "active",
        hold: null,
        work: [{ title: "Add a footer" }],
      });
    } finally {
      await dispose();
    }
  });

  it("moves work to another allowed agent when one runs out of quota, then puts both away", async () => {
    const { stub, daemon, builder, cli, createPersona, dispose } =
      await setUp();
    const spare = await startStubLlmServer();
    try {
      await createPersona("Coach");
      await saveStubProvider(daemon, spare, "e2e-spare");
      await saveModel(daemon, "e2e-spare");
      const backup = await saveRole(daemon, "Backup", "e2e-spare");
      await cli(["persona", "update", "Coach", "--relay-roles", "Backup"]);
      stub.plan = {
        kind: "fail",
        status: 402,
        message: "You have hit your usage limit",
      };
      spare.plan = {
        kind: "script",
        turns: [
          {
            toolCalls: [
              {
                name: "work_report",
                arguments: { status: "ready", summary: "Totals add up" },
              },
            ],
          },
          { text: ["Done"] },
        ],
      };
      const first = await cli<DelegatedWorkRecord>([
        "persona",
        "work",
        "start",
        "Coach",
        "--workspace",
        "Shop",
        "--role",
        "Builder",
        "--prompt",
        "Check the totals",
      ]);
      const done = await eventually(
        () =>
          cli<AssistantGoalRecord>([
            "persona",
            "goal",
            "show",
            first.goal?.identifier ?? "",
          ]),
        (goal) =>
          goal.phase === "done" &&
          goal.work.every((work) => work.state === "archived"),
      );
      expect(done.conclusion).toBe("Totals add up");
      expect(done.work.map((work) => [work.agentRoleId, work.failure])).toEqual(
        [
          [backup.id, null],
          [builder.id, "quota"],
        ],
      );
    } finally {
      await dispose();
      await spare.close();
    }
  });

  it("tells the assistant when an issue it waits for closes", async () => {
    const { stub, daemon, cli, createPersona, messages, dispose } =
      await setUp();
    try {
      const coach = await createPersona("Coach");
      await cli(["persona", "update", "Coach", "--background", "off"]);
      const goal = await cli<AssistantGoalRecord>([
        "persona",
        "goal",
        "create",
        "Coach",
        "--title",
        "Announce the release",
      ]);
      const blocker = await cli<{ id: string; identifier: string }>([
        "issue",
        "create",
        "--title",
        "Ship the release",
      ]);
      stub.plan = { kind: "stream", chunks: ["Announcing"] };
      const wait = await cli<AssistantWait>([
        "persona",
        "wait",
        "add",
        "Coach",
        "--source",
        "issue",
        "--target",
        blocker.identifier,
        "--for",
        "closed",
        "--goal",
        goal.identifier,
      ]);
      const goalPhase = async () =>
        (
          await cli<AssistantGoalRecord>([
            "persona",
            "goal",
            "show",
            goal.identifier,
          ])
        ).phase;
      expect(await goalPhase()).toBe("waiting_event");

      await requestDaemon(
        "issue.update",
        { viewId: "project", id: blocker.id, status: "done" },
        daemon.options,
      );
      await eventually(
        () => messages(coach.homeSessionId),
        (items) =>
          items.some(
            (message) =>
              message.origin?.kind === "followUp" &&
              message.origin.followUpId === wait.id,
          ),
      );
      await eventually(goalPhase, (phase) => phase === "active");
    } finally {
      await dispose();
    }
  });

  it("works out a question in the background and carries on with the user's answer", async () => {
    const { stub, cli, createPersona, messages, dispose } = await setUp();
    try {
      const coach = await createPersona("Coach");
      const call = (name: string, args: Record<string, unknown>) => ({
        toolCalls: [{ name, arguments: args }],
      });
      stub.plan = {
        kind: "script",
        turns: [
          call("work_report", {
            status: "needs_you",
            summary: "Two ways to round",
            question: "Per line or per order?",
          }),
          { text: ["Waiting"] },
          call("request_decide", {
            key: "rounding",
            question: "How should totals round?",
            options: [{ label: "Per line" }, { label: "Per order" }],
            recommended: "Per order",
          }),
          call("background_report", { message: "I need one decision" }),
          { text: ["Reported"] },
        ],
      };
      await cli([
        "persona",
        "work",
        "start",
        "Coach",
        "--workspace",
        "Shop",
        "--prompt",
        "Fix rounding",
        "--role",
        "Builder",
      ]);
      const thread = await eventually(
        () => messages(coach.homeSessionId),
        (items) => items.length > 0,
      );
      expect(thread).toHaveLength(1);
      expect(thread[0]).toMatchObject({
        role: "assistant",
        content: "I need one decision",
        origin: { kind: "background" },
      });
      const [request] = await cli<AgentRequestRecord[]>(["inbox", "requests"]);
      expect(request).toMatchObject({
        kind: "decision",
        sessionId: coach.homeSessionId,
      });

      stub.plan = {
        kind: "script",
        turns: [
          call("background_report", { message: "Rounding per order now" }),
          { text: ["Reported"] },
        ],
      };
      await cli([
        "inbox",
        "resolve",
        request?.id ?? "",
        "--answer",
        "Per order",
      ]);
      const answered = await eventually(
        () => messages(coach.homeSessionId),
        (items) => items.length > 1,
      );
      expect(answered.map((item) => item.content)).toEqual([
        "I need one decision",
        "Rounding per order now",
      ]);
    } finally {
      await dispose();
    }
  });

  it("archives finished work unless the user took it over", async () => {
    const { stub, daemon, cli, createPersona, dispose } = await setUp();
    try {
      const coach = await createPersona("Coach");
      stub.plan = {
        kind: "script",
        turns: Array.from({ length: 10 }, () => ({ text: ["Done"] })),
      };
      const delegate = (title: string) =>
        cli<DelegatedWorkRecord>([
          "persona",
          "work",
          "start",
          "Coach",
          "--workspace",
          "Shop",
          "--prompt",
          title,
          "--title",
          title,
          "--role",
          "Builder",
        ]);
      const settled = (sessionId: string) =>
        eventually(
          () =>
            cli<DelegatedWorkRecord[]>(["persona", "work", "list", "Coach"]),
          (works) =>
            works.some(
              (work) =>
                work.sessionId === sessionId && work.state === "completed",
            ),
        );

      const tidy = await delegate("Tidy the README");
      await settled(tidy.sessionId);
      const archived = await cli<DelegatedWorkRecord>([
        "persona",
        "work",
        "archive",
        "Coach",
        tidy.sessionId,
      ]);
      expect(archived).toMatchObject({
        state: "archived",
        userTookOver: false,
      });

      const bump = await delegate("Bump the version");
      await settled(bump.sessionId);
      await requestDaemon(
        "session.send",
        {
          sessionId: bump.sessionId,
          messageId: crypto.randomUUID(),
          content: "I will take it from here",
        },
        daemon.options,
      );
      const works = await eventually(
        () => cli<DelegatedWorkRecord[]>(["persona", "work", "list", "Coach"]),
        (items) =>
          items.some(
            (work) =>
              work.sessionId === bump.sessionId &&
              work.userTookOver &&
              work.state === "completed",
          ),
      );
      expect(
        works.find((work) => work.sessionId === tidy.sessionId)?.userTookOver,
      ).toBe(false);
      await expect(
        requestDaemon(
          "personalAgent.work.archive",
          { personaId: coach.id, sessionId: bump.sessionId },
          daemon.options,
        ),
      ).rejects.toMatchObject({ reason: "delegation.workTakenOver" });
    } finally {
      await dispose();
    }
  });

  it("keeps the assistant out of a session the user took over until it is handed back", async () => {
    const { stub, daemon, cli, createPersona, messages, dispose } =
      await setUp();
    try {
      const coach = await createPersona("Coach");
      stub.plan = { kind: "stream", chunks: ["Done"] };
      const target = { personaId: coach.id };
      const work = await cli<DelegatedWorkRecord>([
        "persona",
        "work",
        "start",
        "Coach",
        "--workspace",
        "Shop",
        "--prompt",
        "Fix checkout",
        "--role",
        "Builder",
      ]);
      const { sessionId } = work;
      const idle = () =>
        eventually(
          () =>
            requestDaemon("session.snapshot", { sessionId }, daemon.options),
          (value) => value?.activeRun == null,
        );
      const takeOver = async () => {
        await idle();
        await requestDaemon(
          "session.send",
          {
            sessionId,
            messageId: crypto.randomUUID(),
            content: "I will take it from here",
          },
          daemon.options,
        );
        await idle();
      };
      const send = (message: string) =>
        requestDaemon(
          "personalAgent.work.send",
          { ...target, sessionId, message },
          daemon.options,
        );
      const settledCount = async () => {
        await idle();
        return (await messages(sessionId)).length;
      };

      await takeOver();
      const before = await settledCount();
      await expect(send("Also support Safari")).rejects.toMatchObject({
        reason: "delegation.workTakenOver",
      });
      await expect(
        requestDaemon(
          "personalAgent.work.stop",
          { ...target, sessionId },
          daemon.options,
        ),
      ).rejects.toMatchObject({ reason: "delegation.workTakenOver" });
      expect(await settledCount()).toBe(before);

      expect(
        await cli<DelegatedWorkRecord>([
          "persona",
          "work",
          "hand-back",
          "Coach",
          sessionId,
        ]),
      ).toMatchObject({ userTookOver: false });
      await send("Also support Safari");
      expect(await settledCount()).toBeGreaterThan(before);

      await takeOver();
      await expect(send("And Firefox")).rejects.toMatchObject({
        reason: "delegation.workTakenOver",
      });
    } finally {
      await dispose();
    }
  });

  it("stops a deleted assistant's running work, keeps the session, and leaves the user's own turn running", async () => {
    const { stub, daemon, cli, createPersona, dispose } = await setUp();
    try {
      await createPersona("Chief");
      await createPersona("Coach");
      const never = new Promise<void>(() => {});
      stub.plan = {
        kind: "script",
        turns: [
          { text: ["Done"] },
          { text: ["Working", never] },
          { text: ["Working", never] },
        ],
      };
      const start = (prompt: string) =>
        cli<DelegatedWorkRecord>([
          "persona",
          "work",
          "start",
          "Coach",
          "--workspace",
          "Shop",
          "--prompt",
          prompt,
          "--role",
          "Builder",
        ]);
      const snapshot = (sessionId: string) => () =>
        requestDaemon("session.snapshot", { sessionId }, daemon.options);

      const owned = await start("Draft the changelog");
      await eventually(
        snapshot(owned.sessionId),
        (value) =>
          value?.activeRun == null &&
          (value?.messages.some((message) => message.role === "assistant") ??
            false),
      );
      await requestDaemon(
        "session.send",
        {
          sessionId: owned.sessionId,
          messageId: crypto.randomUUID(),
          content: "I will take it from here",
        },
        daemon.options,
      );
      await eventually(
        snapshot(owned.sessionId),
        (value) => value?.activeRun != null,
      );
      const work = await start("Migrate the database");
      await eventually(
        snapshot(work.sessionId),
        (value) => value?.activeRun != null,
      );

      await cli(["persona", "delete", "Coach"]);

      const after = await eventually(
        snapshot(work.sessionId),
        (value) => value?.activeRun == null,
      );
      expect(after?.session.archivedAt ?? null).toBeNull();
      expect((await snapshot(owned.sessionId)())?.activeRun).not.toBeNull();
    } finally {
      await dispose();
    }
  });

  it("posts a reported result without waking a model and tracks it on the issue", async () => {
    const { stub, cli, createPersona, messages, dispose } = await setUp();
    try {
      const coach = await createPersona("Coach");
      const issue = await cli<{ id: string; identifier: string }>([
        "issue",
        "create",
        "--title",
        "Checkout totals are wrong",
        "--status",
        "backlog",
      ]);
      stub.plan = {
        kind: "script",
        turns: [
          {
            toolCalls: [
              {
                name: "work_report",
                arguments: { status: "dropped", summary: "Cannot reproduce" },
              },
            ],
          },
          { text: ["Could not reproduce it"] },
          {
            toolCalls: [
              {
                name: "work_report",
                arguments: {
                  status: "ready",
                  summary: "Totals fixed; rounding untested on refunds",
                },
              },
            ],
          },
          { text: ["Long worker transcript"] },
        ],
      };
      const work = await cli<DelegatedWorkRecord>([
        "persona",
        "work",
        "start",
        "Coach",
        "--workspace",
        "Shop",
        "--prompt",
        "Fix the checkout totals",
        "--role",
        "Builder",
        "--issue",
        issue.identifier,
      ]);
      await eventually(
        () => cli<DelegatedWorkRecord[]>(["persona", "work", "list", "Coach"]),
        (works) => works[0]?.state === "completed",
      );
      await cli([
        "persona",
        "work",
        "send",
        "Coach",
        work.sessionId,
        "Try with a coupon applied",
      ]);
      const thread = await eventually(
        () => messages(coach.homeSessionId),
        (items) => items.some((item) => item.origin?.kind === "background"),
      );
      expect(thread).toHaveLength(1);
      expect(thread[0]).toMatchObject({
        role: "assistant",
        content: "Totals fixed; rounding untested on refunds",
        origin: {
          kind: "background",
          sources: [{ sessionId: work.sessionId, outcome: "ready" }],
        },
      });

      const detail = await cli<{
        issue: { statusCategory: string | null };
        sessions: { sessionId: string }[];
        events: { kind: string; body: string | null }[];
      }>(["issue", "show", issue.id, "--detail"]);
      expect(detail.issue.statusCategory).toBe("started");
      expect(detail.sessions.map((link) => link.sessionId)).toEqual([
        work.sessionId,
      ]);
      expect(
        detail.events
          .filter((event) => event.kind === "commented")
          .map((event) => event.body),
      ).toEqual(["Totals fixed; rounding untested on refunds"]);
    } finally {
      await dispose();
    }
  });

  it("starts a team from a template and keeps each persona to its own work", async () => {
    const { stub, daemon, builder, run, cli, createPersona, dispose } =
      await setUp();
    try {
      const reviewer = await saveRole(daemon, "Reviewer");
      await requestDaemon(
        "teamTemplate.save",
        {
          name: "Release crew",
          members: [
            { agentRoleId: builder.id, prompt: "Build" },
            { agentRoleId: reviewer.id, prompt: "Review" },
          ],
        },
        daemon.options,
      );
      await createPersona("Coach");
      await createPersona("Scout");
      stub.plan = { kind: "stream", chunks: ["Planned"] };

      const work = await cli<DelegatedWorkRecord>([
        "persona",
        "work",
        "start",
        "Coach",
        "--workspace",
        "e2e-shop",
        "--prompt",
        "Plan the release",
        "--team",
        "release crew",
      ]);
      const team = await requestDaemon(
        "team.get",
        { leadSessionId: work.sessionId },
        daemon.options,
      );
      expect(team?.team.roster?.members.map((member) => member.name)).toEqual([
        "Reviewer",
      ]);
      expect(work).toMatchObject({
        agentRoleId: builder.id,
        teamTemplateId: expect.any(String),
      });

      const both = await run([
        "persona",
        "work",
        "start",
        "Coach",
        "--workspace",
        "Shop",
        "--prompt",
        "x",
        "--role",
        "Builder",
        "--team",
        "Release crew",
      ]);
      expect(both.code).not.toBe(0);
      expect(both.stderr).toContain("either an agent role or a team template");

      const personal = await run([
        "persona",
        "work",
        "start",
        "Coach",
        "--workspace",
        "Personal",
        "--prompt",
        "x",
      ]);
      expect(personal.code).not.toBe(0);
      expect(personal.stderr).toContain('No workspace matches "Personal"');

      const foreign = await run([
        "persona",
        "work",
        "stop",
        "Scout",
        work.sessionId,
      ]);
      expect(foreign.code).not.toBe(0);
      expect(foreign.stderr).toContain("No work session you delegated");
      expect(
        await cli<DelegatedWorkRecord[]>(["persona", "work", "list", "Scout"]),
      ).toEqual([]);

      const catalog = await cli<{
        workspaces: { id: string }[];
        agentRoles: { name: string }[];
        teamTemplates: { name: string; members: string[] }[];
      }>(["persona", "work", "catalog"]);
      expect(catalog.workspaces.map((item) => item.id)).toEqual(["e2e-shop"]);
      expect(catalog.agentRoles.map((item) => item.name).sort()).toEqual([
        "Builder",
        "Reviewer",
      ]);
      expect(catalog.teamTemplates).toEqual([
        expect.objectContaining({
          name: "Release crew",
          members: ["Builder", "Reviewer"],
        }),
      ]);
    } finally {
      await dispose();
    }
  });
});
