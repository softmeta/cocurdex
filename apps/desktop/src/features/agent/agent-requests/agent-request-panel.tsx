import { Inbox } from "lucide-react";
import { useTranslation } from "react-i18next";
import { AgentRequestItem } from "./agent-request-item";
import { useOpenAgentRequests } from "./agent-request-queries";

export function AgentRequestPanel({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation("agent");
  const open = useOpenAgentRequests(sessionId);
  if (open.length === 0) return null;

  return (
    <section
      aria-label={t("agentRequest.panelLabel")}
      className="w-full rounded-panel border border-chat-border bg-chat-surface-raised px-3 py-2 text-chat-fg shadow-chat-soft"
    >
      <div className="flex h-6 items-center gap-2">
        <Inbox className="size-3.5 shrink-0 text-chat-fg-muted" />
        <span className="shrink-0 font-medium text-chat-fg-muted text-meta uppercase tracking-[0.18em]">
          {t("agentRequest.panelLabel")}
        </span>
      </div>
      <ul className="mt-1 flex flex-col gap-3 pb-1">
        {open.map((request) => (
          <li key={request.id}>
            <AgentRequestItem request={request} />
          </li>
        ))}
      </ul>
    </section>
  );
}
