import type {
  CocurdexDaemonEvent,
  ContextTransferRecord,
} from "@cocurdex/shared";
import { useMemo } from "react";
import useSWRSubscription from "swr/subscription";
import { hostConnection } from "@/connection";

export type HandoffsByMessage = ReadonlyMap<string, ContextTransferRecord>;

function mayAddHandoff(event: CocurdexDaemonEvent) {
  return event.type === "data.changed" && event.areas.includes("agent");
}

/** Handoffs by the message that carried them to the agent. */
export function useContextHandoffs(
  hostId: string,
  sessionId: string,
  enabled: boolean,
): HandoffsByMessage | undefined {
  const { data } = useSWRSubscription(
    enabled ? (["session.contextTransfers", hostId, sessionId] as const) : null,
    ([method, host, session], { next }) => {
      const connection = hostConnection(host);
      const load = () =>
        connection.request(method, { sessionId: session }).then(
          (transfers) => next(null, transfers),
          (error: unknown) => next(error as Error),
        );
      void load();
      const stopEvents = connection.onEvent((event) => {
        if (mayAddHandoff(event)) void load();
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
  const transfers: ContextTransferRecord[] | undefined = data;
  return useMemo(
    () =>
      transfers &&
      new Map(
        transfers.flatMap((transfer) =>
          transfer.consumedByMessageId
            ? [[transfer.consumedByMessageId, transfer] as const]
            : [],
        ),
      ),
    [transfers],
  );
}
