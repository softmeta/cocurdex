import { ScrollView, StyleSheet, useWindowDimensions } from "react-native";
import { layout, space } from "@/theme";
import { useScrollIndicatorWhileScrolling } from "@/ui";
import { AgentRequestCard } from "./agent-request-card";
import { useOpenAgentRequests } from "./agent-request-queries";

const MAX_SCREEN_SHARE = 0.45;

/** What the agent asked the user to do; the agent keeps working while these stay open. */
export function AgentRequestStrip({
  hostId,
  sessionId,
  canResolve,
  onFailed,
}: {
  hostId: string;
  sessionId: string;
  canResolve: boolean;
  onFailed(): void;
}) {
  const open = useOpenAgentRequests(hostId, sessionId);
  const { height } = useWindowDimensions();
  const scrollIndicator = useScrollIndicatorWhileScrolling();
  if (open.length === 0) return null;
  return (
    <ScrollView
      {...scrollIndicator}
      contentContainerStyle={styles.strip}
      keyboardShouldPersistTaps="handled"
      scrollsChildToFocus={false}
      style={[styles.scroll, { maxHeight: height * MAX_SCREEN_SHARE }]}
      testID="agent-requests"
    >
      {open.map((request) => (
        <AgentRequestCard
          key={request.id}
          canResolve={canResolve}
          hostId={hostId}
          onFailed={onFailed}
          request={request}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  strip: {
    gap: space.lg,
    paddingHorizontal: layout.sideMargin,
    paddingBottom: space.sm,
  },
});
