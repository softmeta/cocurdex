import type { AgentRequestOutcome, AgentRequestRecord } from "@cocurdex/shared";
import useSWRSubscription, {
  type SWRSubscriptionOptions,
} from "swr/subscription";
import { hostConnection } from "@/connection";

/** The open requests a session filed, reloaded whenever the daemon reports an agent change. */
export function useOpenAgentRequests(hostId: string, sessionId: string) {
  const { data } = useSWRSubscription(
    ["agentRequest.list", hostId, sessionId] as const,
    (
      [method, host, id],
      { next }: SWRSubscriptionOptions<AgentRequestRecord[], Error>,
    ) => {
      const connection = hostConnection(host);
      const load = () =>
        connection.request(method, { sessionId: id }).then(
          (requests) =>
            next(
              null,
              requests.filter((request) => request.status === "open"),
            ),
          (error: unknown) => next(error as Error),
        );
      void load();
      const stopEvents = connection.onEvent((event) => {
        if (event.type === "data.changed" && event.areas.includes("agent")) {
          void load();
        }
      });
      const stopState = connection.subscribeState((state) => {
        if (state.status === "live") void load();
      });
      return () => {
        stopEvents();
        stopState();
      };
    },
  );
  return data ?? [];
}

export function resolveAgentRequest(
  hostId: string,
  id: string,
  outcome: AgentRequestOutcome,
) {
  return hostConnection(hostId).request("agentRequest.resolve", {
    id,
    outcome,
  });
}
