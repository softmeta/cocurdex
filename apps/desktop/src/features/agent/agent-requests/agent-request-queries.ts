import type { AgentRequestOutcome, AgentRequestRecord } from "@cocurdex/shared";
import useSWR from "swr";
import { desktopApi, requestDaemon, useMountEffect } from "@/lib";

const NO_REQUESTS: AgentRequestRecord[] = [];

export function useOpenAgentRequests(sessionId: string) {
  const { data, mutate } = useSWR(
    ["agentRequest.list", sessionId],
    () => requestDaemon("agentRequest.list", { sessionId }),
    { dedupingInterval: 0 },
  );
  useMountEffect(() =>
    desktopApi.onDataChanged((event) => {
      if (event.areas.includes("agent")) void mutate();
    }),
  );
  const open = (data ?? NO_REQUESTS).filter(
    (request) => request.status === "open",
  );
  const resolve = async (id: string, outcome: AgentRequestOutcome) => {
    await requestDaemon("agentRequest.resolve", { id, outcome });
    await mutate();
  };
  return { open, resolve };
}
