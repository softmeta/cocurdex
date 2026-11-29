import { Check, Inbox, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button, Text } from "@/components/ui";
import { useOpenAgentRequests } from "./agent-request-queries";

export function AgentRequestPanel({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation("agent");
  const { open, resolve } = useOpenAgentRequests(sessionId);
  if (open.length === 0) return null;

  const settle = (id: string, outcome: "done" | "declined") =>
    resolve(id, outcome).catch((error: unknown) =>
      toast.error(error instanceof Error ? error.message : String(error)),
    );

  return (
    <section
      aria-label={t("agentRequest.panelLabel")}
      className="w-full rounded-panel border border-chat-border bg-chat-surface-raised px-3 py-2 text-chat-fg shadow-chat-soft"
    >
      <div className="flex h-6 items-center gap-2">
        <Inbox className="size-3.5 shrink-0 text-chat-fg-muted" />
        <span className="shrink-0 text-meta font-medium uppercase tracking-[0.18em] text-chat-fg-muted">
          {t("agentRequest.panelLabel")}
        </span>
      </div>
      <ul className="mt-1 flex flex-col gap-1">
        {open.map((request) => (
          <li
            className="flex min-w-0 items-start gap-2 rounded-control py-1 ps-1"
            data-agent-request-id={request.id}
            key={request.id}
          >
            <div className="min-w-0 flex-1">
              <Text size="body" truncate>
                {request.title}
              </Text>
              {request.detail ? (
                <Text className="line-clamp-3" size="meta" tone="muted">
                  {request.detail}
                </Text>
              ) : null}
            </div>
            <Button
              onClick={() => void settle(request.id, "done")}
              size="sm"
              variant="ghost"
            >
              <Check className="size-3.5" />
              {t("agentRequest.done")}
            </Button>
            <Button
              onClick={() => void settle(request.id, "declined")}
              size="sm"
              variant="ghost"
            >
              <X className="size-3.5" />
              {t("agentRequest.decline")}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
