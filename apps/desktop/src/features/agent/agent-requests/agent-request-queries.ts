import type {
  AgentRequestRecord,
  ResolveAgentRequestPayload,
} from "@cocurdex/shared";
import { errorReason } from "@cocurdex/shared";
import useSWR, { mutate as mutateGlobal } from "swr";
import { desktopApi, requestDaemon, useMountEffect } from "@/lib";

const REQUESTS_KEY = "agentRequest.list";
const NO_REQUESTS: AgentRequestRecord[] = [];

/** What agents asked the user for and still wait on: of one session, or of all without one. */
export function useOpenAgentRequests(sessionId: string | null) {
  const { data, mutate } = useSWR(
    [REQUESTS_KEY, sessionId],
    () => requestDaemon("agentRequest.list", { sessionId }),
    { dedupingInterval: 0 },
  );
  useMountEffect(() =>
    desktopApi.onDataChanged((event) => {
      if (event.areas.includes("agent")) void mutate();
    }),
  );
  return (data ?? NO_REQUESTS).filter((request) => request.status === "open");
}

export async function resolveAgentRequest(payload: ResolveAgentRequestPayload) {
  try {
    await requestDaemon("agentRequest.resolve", payload);
  } catch (error) {
    // Answered on another device in the meantime: the list below drops it.
    if (errorReason(error) !== "agentRequest.notOpen") throw error;
  } finally {
    await mutateGlobal((key) => Array.isArray(key) && key[0] === REQUESTS_KEY);
  }
}
