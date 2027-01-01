import { requestDaemon, subscribeDaemonEvents } from "@cocurdex/daemon/client";
import type {
  AgentRequestRecord,
  AlertEvent,
  InboxItem,
  PersonalAgentRecord,
} from "@cocurdex/shared";
import { saveStubProvider } from "@cocurdex/test-harness/helpers/chat-session";
import {
  spawnDaemon,
  waitFor,
} from "@cocurdex/test-harness/helpers/daemon-process";
import { startStubLlmServer } from "@cocurdex/test-harness/helpers/llm-stub";
import { expect, it } from "vitest";
import { runCli } from "./helpers/cli";

it("files a request without blocking the turn, and tells the agent the outcome once after the user resolves it", async () => {
  const stub = await startStubLlmServer();
  const daemon = await spawnDaemon();
  const alerts: AlertEvent[] = [];
  const subscription = await subscribeDaemonEvents((event) => {
    if (event.type === "alert") alerts.push(event);
  }, daemon.options);
  try {
    await saveStubProvider(daemon, stub);
    const now = new Date().toISOString();
    await requestDaemon(
      "provider.model.save",
      {
        model: {
          providerId: "e2e-stub",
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
    const cli = async <T>(args: string[]) => {
      const result = await runCli([...args, "--json"], {
        userDataPath: daemon.userDataPath,
      });
      return {
        code: result.code,
        value: result.code === 0 ? (JSON.parse(result.stdout) as T) : null,
      };
    };
    const { value: coach } = await cli<PersonalAgentRecord>([
      "persona",
      "create",
      "--name",
      "Coach",
      "--provider",
      "e2e-stub",
      "--model",
      "e2e-agent-model",
    ]);
    const homeSessionId = coach?.homeSessionId as string;
    const fileTurn = {
      toolCalls: [
        {
          name: "request_file",
          arguments: {
            kind: "sign-in",
            key: "mcp:linear",
            title: "Sign in to Linear",
            detail: "I need it to read your issues.",
          },
        },
      ],
    };
    stub.plan = {
      kind: "script",
      turns: [fileTurn, fileTurn, { text: ["Asked you; drafting meanwhile"] }],
    };
    const alertsBefore = alerts.length;
    await cli(["persona", "send", "Coach", "Plan my sprint", "--wait"]);

    const { value: open } = await cli<AgentRequestRecord[]>([
      "inbox",
      "requests",
    ]);
    expect(open).toEqual([
      expect.objectContaining({
        sessionId: homeSessionId,
        status: "open",
        title: "Sign in to Linear",
      }),
    ]);
    const request = open?.[0] as AgentRequestRecord;
    expect(alerts.slice(alertsBefore)).toEqual([
      expect.objectContaining({
        sessionId: homeSessionId,
        kind: "question",
        detail: "Sign in to Linear",
      }),
    ]);
    const { value: inbox } = await cli<InboxItem[]>(["inbox"]);
    expect(inbox).toContainEqual(
      expect.objectContaining({ kind: "request", requestId: request.id }),
    );

    stub.plan = { kind: "script", turns: [{ text: ["Thanks, reading now"] }] };
    const answered = stub.requests.length;
    const resolved = await cli<AgentRequestRecord>([
      "inbox",
      "resolve",
      request.id,
      "--done",
      "--note",
      "Signed in as the team account",
    ]);
    expect(resolved.value).toMatchObject({ status: "done" });
    expect(
      (await cli(["inbox", "resolve", request.id, "--decline"])).code,
    ).not.toBe(0);

    await waitFor(() => stub.requests.length > answered);
    const notice = JSON.stringify(stub.requests.at(-1)?.body.messages);
    expect(notice).toContain("Sign in to Linear");
    expect(notice).toContain("Signed in as the team account");
    const { messages } = await requestDaemon(
      "session.listMessages",
      { sessionId: homeSessionId },
      daemon.options,
    );
    expect(
      messages.filter((message) => message.origin?.kind === "agentRequest"),
    ).toEqual([
      expect.objectContaining({
        origin: expect.objectContaining({
          requestId: request.id,
          outcome: "done",
        }),
      }),
    ]);
    expect((await cli<InboxItem[]>(["inbox"])).value).not.toContainEqual(
      expect.objectContaining({ kind: "request" }),
    );
  } finally {
    subscription.close();
    await daemon.dispose();
    await stub.close();
  }
});
