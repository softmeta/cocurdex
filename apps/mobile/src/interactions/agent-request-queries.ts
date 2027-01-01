import {
  type AgentRequestRecord,
  errorReason,
  type ResolveAgentRequestPayload,
} from "@cocurdex/shared";
import useSWRSubscription, {
  type SWRSubscriptionOptions,
} from "swr/subscription";
import { hostConnection } from "@/connection";

/** Hosts from before decisions existed send requests without options. */
function withOptions(request: AgentRequestRecord): AgentRequestRecord {
  return { ...request, options: request.options ?? [] };
}

/**
 * What agents asked the user for and still wait on, of one session or of all without one, reloaded
 * whenever the daemon reports an agent change.
 */
export function useOpenAgentRequests(hostId: string, sessionId: string | null) {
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
              requests
                .filter((request) => request.status === "open")
                .map(withOptions),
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

export async function resolveAgentRequest(
  hostId: string,
  payload: ResolveAgentRequestPayload,
) {
  try {
    await hostConnection(hostId).request("agentRequest.resolve", payload);
  } catch (error) {
    // Answered on another device in the meantime: the next reload drops it.
    if (errorReason(error) !== "agentRequest.notOpen") throw error;
  }
}
