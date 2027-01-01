import { useStore } from "jotai";
import useSWR from "swr";
import { sessionsAtom } from "@/features/sessions";
import { desktopApi, requestDaemon, useMountEffect } from "@/lib";

const REFRESH_DELAY_MS = 250;

/** Reloads when sessions, assistants, or what agents asked for changed. */
function useWorkRevalidation(reload: () => void) {
  const store = useStore();
  useMountEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        reload();
      }, REFRESH_DELAY_MS);
    };
    const stopSessions = store.sub(sessionsAtom, refresh);
    const stopData = desktopApi.onDataChanged((event) => {
      if (event.areas.some((area) => area === "personal" || area === "agent"))
        refresh();
    });
    return () => {
      if (timer) clearTimeout(timer);
      stopSessions();
      stopData();
    };
  });
}

export function usePersonalWork(personaId: string) {
  const result = useSWR(
    ["personalAgent.work.list", personaId],
    () => requestDaemon("personalAgent.work.list", { personaId }),
    { dedupingInterval: 0 },
  );
  useWorkRevalidation(() => void result.mutate());
  return result;
}

export function usePersonalGoals(personaId: string) {
  const result = useSWR(
    ["personalAgent.goal.list", personaId],
    () => requestDaemon("personalAgent.goal.list", { personaId, closed: true }),
    { dedupingInterval: 0 },
  );
  useWorkRevalidation(() => void result.mutate());
  return result;
}

export function useAssistantQueue() {
  const { data, mutate } = useSWR(
    "personalAgent.queue.get",
    () => requestDaemon("personalAgent.queue.get"),
    { dedupingInterval: 0 },
  );
  useMountEffect(() =>
    desktopApi.onDataChanged((event) => {
      if (event.areas.includes("personal")) void mutate();
    }),
  );
  const setPaused = (paused: boolean) =>
    mutate(requestDaemon("personalAgent.queue.setPaused", { paused }), {
      revalidate: false,
    });
  return { paused: data?.paused ?? false, setPaused };
}

export function useApplicationRules(personaId: string) {
  const { data, mutate } = useSWR(
    ["personalAgent.applicationRule.list", personaId],
    async () => {
      const [rules, connections] = await Promise.all([
        requestDaemon("personalAgent.applicationRule.list", { personaId }),
        requestDaemon("application.list"),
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
    { dedupingInterval: 0 },
  );
  useMountEffect(() =>
    desktopApi.onDataChanged((event) => {
      if (event.areas.includes("personal") || event.areas.includes("agent"))
        void mutate();
    }),
  );
  const reset = async (rule: { connectionId: string; tool: string }) => {
    await requestDaemon("personalAgent.applicationRule.set", {
      personaId,
      connectionId: rule.connectionId,
      tool: rule.tool,
      rule: null,
    });
    await mutate();
  };
  return { rules: data ?? [], reset };
}

export function useAssistantMetrics(personaId: string) {
  return useSWR(["personalAgent.metrics.get", personaId], () =>
    requestDaemon("personalAgent.metrics.get", { personaId }),
  );
}

export function useWorkCleanup() {
  return useSWR("personalAgent.cleanup.list", () =>
    requestDaemon("personalAgent.cleanup.list"),
  );
}
