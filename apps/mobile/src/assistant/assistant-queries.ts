import {
  isUnknownDaemonMethodError,
  loadPersonalAgents,
} from "@cocurdex/client-runtime";
import {
  type AssistantGoalRecord,
  type DelegatedWorkRecord,
  isSupportedLocale,
  type UpdatePersonalAgentPayload,
} from "@cocurdex/shared";
import i18n from "i18next";
import { useState } from "react";
import useSWR, { mutate } from "swr";
import { hostConnection } from "@/connection";

const DAEMON_READ = { dedupingInterval: 0 };
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const ASSISTANT_METHODS = new Set([
  "personalAgent.list",
  "inbox.list",
  "inbox.brief",
  "personalAgent.work.list",
  "personalAgent.goal.list",
  "personalAgent.queue.get",
  "personalAgent.applicationRule.list",
  "session.interactions",
  "routine.list",
  "followUp.list",
  "session.lastMessage",
]);

function uiLocale() {
  return isSupportedLocale(i18n.language) ? i18n.language : null;
}

export function usePersonalAgents(hostId: string) {
  return useSWR(
    ["personalAgent.list", hostId] as const,
    ([method, id]) =>
      loadPersonalAgents(
        () => hostConnection(id).request(method),
        () =>
          hostConnection(id).request("personalAgent.ensureDefault", {
            locale: uiLocale(),
          }),
      ),
    DAEMON_READ,
  );
}

let draftRequest = 0;

export function useAssistantDraft(hostId: string | null) {
  const [request] = useState(() => ++draftRequest);
  return useSWR(
    hostId ? (["personalAgent.draft", hostId, request] as const) : null,
    ([method, id]) =>
      hostConnection(id).request(method, {
        locale: uiLocale(),
      }),
    { ...DAEMON_READ, revalidateOnFocus: false },
  );
}

export function useInbox(hostId: string) {
  return useSWR(
    ["inbox.list", hostId] as const,
    ([method, id]) => hostConnection(id).request(method),
    DAEMON_READ,
  );
}

export function useBrief(hostId: string) {
  return useSWR(
    ["inbox.brief", hostId, timeZone] as const,
    ([method, id, zone]) =>
      hostConnection(id).request(method, { timeZone: zone }),
    DAEMON_READ,
  );
}

export function revalidateAssistant(hostId: string) {
  return mutate(
    (key) =>
      Array.isArray(key) && ASSISTANT_METHODS.has(key[0]) && key[1] === hostId,
  );
}

export function useLatestReply(
  hostId: string,
  sessionId: string,
  stamp: string | null,
) {
  return useSWR(
    stamp ? (["session.lastMessage", hostId, sessionId, stamp] as const) : null,
    ([method, id, session]) =>
      hostConnection(id).request(method, { sessionId: session }),
    DAEMON_READ,
  );
}

export function usePersonalWork(hostId: string, personaId: string) {
  return useSWR(
    ["personalAgent.work.list", hostId, personaId] as const,
    ([method, id, persona]) =>
      hostConnection(id).request(method, { personaId: persona }),
    DAEMON_READ,
  );
}

/** Empty on a computer whose daemon does not know goals yet; its work is listed as it is. */
export function usePersonalGoals(hostId: string, personaId: string) {
  return useSWR(
    ["personalAgent.goal.list", hostId, personaId] as const,
    async ([method, id, persona]): Promise<AssistantGoalRecord[]> => {
      try {
        return await hostConnection(id).request(method, {
          personaId: persona,
          closed: true,
        });
      } catch (error) {
        if (isUnknownDaemonMethodError(error)) return [];
        throw error;
      }
    },
    DAEMON_READ,
  );
}

export function useAssistantQueue(hostId: string) {
  return useSWR(
    ["personalAgent.queue.get", hostId] as const,
    ([method, id]) => hostConnection(id).request(method),
    DAEMON_READ,
  );
}

export function useSessionInteractions(
  hostId: string,
  sessionId: string | null,
) {
  return useSWR(
    sessionId ? (["session.interactions", hostId, sessionId] as const) : null,
    ([method, id, session]) =>
      hostConnection(id).request(method, { sessionId: session }),
    DAEMON_READ,
  );
}

export function useApplicationRules(hostId: string, personaId: string) {
  return useSWR(
    ["personalAgent.applicationRule.list", hostId, personaId] as const,
    async ([method, id, persona]) => {
      const connection = hostConnection(id);
      const [rules, connections] = await Promise.all([
        connection.request(method, { personaId: persona }),
        connection.request("application.list"),
      ]);
      const names = new Map(
        connections.map((item) => [item.id, item.displayName]),
      );
      return rules
        .filter((rule) => rule.goalIssueId === null)
        .map((rule) => ({
          ...rule,
          applicationName: names.get(rule.connectionId) ?? rule.connectionId,
        }));
    },
    DAEMON_READ,
  );
}

export type GoalChange =
  | { kind: "accept" }
  | { kind: "reopen"; feedback: string }
  | { kind: "snooze"; until: string }
  | { kind: "drop" };

/** Runs one of the user's decisions on a goal and shows the lists as they are afterwards. */
export async function changeGoal(
  hostId: string,
  goal: AssistantGoalRecord,
  change: GoalChange,
) {
  const connection = hostConnection(hostId);
  const target = { goal: goal.issueId };
  try {
    if (change.kind === "accept") {
      await connection.request("personalAgent.goal.accept", target);
    } else if (change.kind === "reopen") {
      await connection.request("personalAgent.goal.reopen", {
        ...target,
        feedback: change.feedback,
      });
    } else if (change.kind === "snooze") {
      await connection.request("personalAgent.goal.snooze", {
        ...target,
        until: change.until,
      });
    } else {
      await connection.request("personalAgent.goal.drop", target);
    }
  } finally {
    await revalidateAssistant(hostId);
  }
}

export async function updateAssistant(
  hostId: string,
  payload: UpdatePersonalAgentPayload,
) {
  await hostConnection(hostId).request("personalAgent.update", payload);
  await revalidateAssistant(hostId);
}

export async function pauseAllQueues(hostId: string, paused: boolean) {
  await hostConnection(hostId).request("personalAgent.queue.setPaused", {
    paused,
  });
  await revalidateAssistant(hostId);
}

export async function clearApplicationRule(
  hostId: string,
  rule: { personaId: string; connectionId: string; tool: string },
) {
  await hostConnection(hostId).request("personalAgent.applicationRule.set", {
    personaId: rule.personaId,
    connectionId: rule.connectionId,
    tool: rule.tool,
    rule: null,
  });
  await revalidateAssistant(hostId);
}

export function useRoutines(hostId: string, agentId: string) {
  return useSWR(
    ["routine.list", hostId, agentId] as const,
    ([method, id, agent]) =>
      hostConnection(id).request(method, { agentId: agent }),
    DAEMON_READ,
  );
}

export function usePendingFollowUps(hostId: string, agentId: string) {
  return useSWR(
    ["followUp.list", hostId, agentId] as const,
    ([method, id, agent]) =>
      hostConnection(id).request(method, { agentId: agent, status: "pending" }),
    DAEMON_READ,
  );
}

export async function cancelFollowUp(hostId: string, id: string) {
  await hostConnection(hostId).request("followUp.cancel", { id });
  await mutate(
    (key) =>
      Array.isArray(key) && key[0] === "followUp.list" && key[1] === hostId,
  );
}

export async function handBackWork(
  hostId: string,
  work: Pick<DelegatedWorkRecord, "personaId" | "sessionId">,
) {
  await hostConnection(hostId).request("personalAgent.work.handBack", {
    personaId: work.personaId,
    sessionId: work.sessionId,
  });
  await mutate(
    (key) =>
      Array.isArray(key) &&
      key[0] === "personalAgent.work.list" &&
      key[1] === hostId,
  );
}
