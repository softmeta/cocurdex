import {
  assistantGoalStatus,
  assistantOverviewSections,
} from "@cocurdex/client-runtime";
import type {
  AgentRequestRecord,
  AssistantGoalRecord,
  DelegatedWorkRecord,
  InboxItem,
} from "@cocurdex/shared";
import { describe, expect, it } from "vitest";

const NOW = new Date("2027-01-01T10:00:00.000Z");

function work(
  sessionId: string,
  patch: Partial<DelegatedWorkRecord> = {},
): DelegatedWorkRecord {
  return {
    sessionId,
    personaId: "p1",
    title: sessionId,
    workspaceId: "w1",
    workspaceName: "Storefront",
    agentType: "pi",
    agentRoleId: null,
    teamTemplateId: null,
    worktreePath: null,
    state: "completed",
    waitingFor: null,
    userTookOver: false,
    host: null,
    createdAt: "2027-01-01T08:00:00.000Z",
    updatedAt: "2027-01-01T08:00:00.000Z",
    ...patch,
  };
}

function goal(
  issueId: string,
  patch: Partial<AssistantGoalRecord> = {},
): AssistantGoalRecord {
  return {
    issueId,
    personaId: "p1",
    phase: "active",
    doneWhen: "",
    constraints: [],
    conclusion: null,
    checks: [],
    nextAction: null,
    waitingFor: null,
    acceptanceSteps: [],
    deliverable: false,
    plan: null,
    hold: null,
    snoozedUntil: null,
    revision: 1,
    createdAt: "2027-01-01T08:00:00.000Z",
    updatedAt: "2027-01-01T08:00:00.000Z",
    finishedAt: null,
    identifier: issueId,
    title: issueId,
    description: null,
    priority: "none",
    workspaceId: null,
    statusCategory: null,
    work: [],
    ...patch,
  };
}

function inboxItem(id: string, patch: Partial<InboxItem>): InboxItem {
  return {
    id,
    kind: "request",
    form: "personal",
    sessionId: "home",
    workspaceId: null,
    routineId: null,
    runId: null,
    title: id,
    detail: null,
    at: "2027-01-01T08:00:00.000Z",
    ...patch,
  };
}

function sections(
  patch: Partial<Parameters<typeof assistantOverviewSections>[0]>,
) {
  return assistantOverviewSections({
    homeSessionId: "home",
    goals: [],
    work: [],
    requests: [],
    inbox: [],
    routines: [],
    now: NOW,
    ...patch,
  });
}

const ids = (goals: AssistantGoalRecord[]) => goals.map((item) => item.issueId);

describe("assistant overview", () => {
  it("puts each goal in one section, those waiting for the user first", () => {
    const result = sections({
      goals: [
        goal("running", { updatedAt: "2027-01-01T09:30:00.000Z" }),
        goal("asks", { phase: "waiting_user" }),
        goal("ready", { phase: "review" }),
        goal("tomorrow", {
          phase: "review",
          snoozedUntil: "2027-01-02T09:00:00.000Z",
        }),
        goal("back", {
          phase: "review",
          updatedAt: "2027-01-01T09:00:00.000Z",
          snoozedUntil: "2027-01-01T09:00:00.000Z",
        }),
        goal("low", { phase: "queued", priority: "low" }),
        goal("urgent", { phase: "queued", priority: "urgent" }),
        goal("finished", { phase: "done" }),
      ],
    });
    expect(ids(result.active)).toEqual(["asks", "running"]);
    expect(ids(result.review)).toEqual(["ready", "back"]);
    expect(ids(result.snoozed)).toEqual(["tomorrow"]);
    expect(ids(result.queued)).toEqual(["urgent", "low"]);
    expect(ids(result.recent)).toEqual(["finished"]);
  });

  it("keeps sessions that belong to no listed goal within reach", () => {
    const owned = work("owned", { state: "running" });
    const result = sections({
      goals: [goal("g", { work: [owned] })],
      work: [owned, work("old"), work("live", { state: "running" })],
    });
    expect(result.looseWork.map((item) => item.sessionId)).toEqual(["live"]);
    expect(result.looseResults.map((item) => item.sessionId)).toEqual(["old"]);
  });

  it("shows only what this assistant needs, with the request to answer", () => {
    const request = { id: "r1" } as AgentRequestRecord;
    const result = sections({
      work: [work("owned")],
      requests: [request],
      inbox: [
        inboxItem("request:r1", { requestId: "r1" }),
        inboxItem("session:owned", { kind: "approval", sessionId: "owned" }),
        inboxItem("session:other", { kind: "approval", sessionId: "other" }),
        inboxItem("done", { kind: "completed" }),
      ],
    });
    expect(result.needsYou).toMatchObject([
      { kind: "request", request },
      { kind: "inbox", item: { id: "session:owned" } },
    ]);
  });

  it("says what is most pressing about a goal", () => {
    const status = (patch: Partial<AssistantGoalRecord>) =>
      assistantGoalStatus(goal("g", patch));
    expect(
      status({
        work: [
          work("a", { state: "running" }),
          work("b", { state: "running", waitingFor: "permission" }),
        ],
      }),
    ).toMatchObject({ status: "waitingForYou", work: { sessionId: "b" } });
    expect(status({ phase: "waiting_event" }).kind).toBe("waitingForEvent");
    expect(
      status({ work: [work("a", { state: "failed" }), work("b")] }),
    ).toMatchObject({ status: "failed" });
    expect(status({ work: [work("a")] }).kind).toBe("inProgress");
  });
});
