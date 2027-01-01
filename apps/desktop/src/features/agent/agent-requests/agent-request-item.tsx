import type {
  AgentRequestAnswer,
  AgentRequestOption,
  AgentRequestOutcome,
  AgentRequestRecord,
} from "@cocurdex/shared";
import { Check, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button, Text, Textarea } from "@/components/ui";
import { resolveAgentRequest } from "./agent-request-queries";

function useOptionLabel(kind: AgentRequestRecord["kind"]) {
  const { t } = useTranslation("agent");
  const scopes: Record<string, string> = {
    once: t("agentRequest.approveOnce"),
    goal: t("agentRequest.approveGoal"),
    always: t("agentRequest.approveAlways"),
  };
  return (option: AgentRequestOption) =>
    (kind === "approval" && scopes[option.id]) || option.label;
}

function OtherAnswer({
  disabled,
  onCancel,
  onSubmit,
}: {
  disabled: boolean;
  onCancel(): void;
  onSubmit(text: string): void;
}) {
  const { t } = useTranslation("agent");
  const [text, setText] = useState("");
  const answer = text.trim();
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (answer) onSubmit(answer);
      }}
    >
      <Textarea
        aria-label={t("agentRequest.otherPlaceholder")}
        autoFocus
        className="min-h-16 resize-none"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey))
            return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
        placeholder={t("agentRequest.otherPlaceholder")}
        value={text}
      />
      <div className="flex justify-end gap-1.5">
        <Button onClick={onCancel} size="sm" variant="ghost">
          {t("agentRequest.cancel")}
        </Button>
        <Button disabled={disabled || !answer} size="sm" type="submit">
          {t("agentRequest.send")}
        </Button>
      </div>
    </form>
  );
}

/** One request with everything needed to answer it in place. */
export function AgentRequestItem({ request }: { request: AgentRequestRecord }) {
  const { t, i18n } = useTranslation("agent");
  const optionLabel = useOptionLabel(request.kind);
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);
  const approval = request.kind === "approval";
  const choices = request.options;

  const settle = async (
    outcome: AgentRequestOutcome,
    answer?: Partial<AgentRequestAnswer>,
  ) => {
    setBusy(true);
    try {
      await resolveAgentRequest({ id: request.id, outcome, answer });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <article
      aria-label={request.title}
      className="flex min-w-0 flex-col gap-2"
      data-agent-request-id={request.id}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <Text className="break-words" size="body" weight="medium">
          {request.title}
        </Text>
        {request.detail && approval ? (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-control bg-chat-code-panel px-2.5 py-2 font-mono text-chat-fg-secondary text-meta">
            {request.detail}
          </pre>
        ) : null}
        {request.detail && !approval ? (
          <Text
            className="max-h-40 overflow-auto whitespace-pre-wrap break-words"
            size="meta"
            tone="muted"
          >
            {request.detail}
          </Text>
        ) : null}
        {request.reason ? (
          <Text className="break-words" size="meta" tone="muted">
            {t("agentRequest.reason", { reason: request.reason })}
          </Text>
        ) : null}
        {request.expiresAt ? (
          <Text size="meta" tone="muted">
            {t("agentRequest.answerBy", {
              time: new Intl.DateTimeFormat(i18n.language, {
                dateStyle: "short",
                timeStyle: "short",
              }).format(new Date(request.expiresAt)),
            })}
          </Text>
        ) : null}
      </div>
      {!approval && choices.length > 0 ? (
        <div className="flex flex-col gap-1">
          {choices.map((option) => (
            <Button
              className="h-auto w-full flex-col items-start gap-0.5 whitespace-normal px-2.5 py-1.5 text-start font-normal"
              disabled={busy}
              key={option.id}
              onClick={() => void settle("done", { option: option.id })}
              variant="outline"
            >
              <span className="flex w-full items-baseline gap-2">
                <span className="min-w-0 flex-1 break-words">
                  {option.label}
                </span>
                {option.id === request.recommended ? (
                  <Text className="shrink-0" size="meta" tone="muted">
                    {t("agentRequest.recommended")}
                  </Text>
                ) : null}
              </span>
              {option.detail ? (
                <Text className="break-words" size="meta" tone="muted">
                  {option.detail}
                </Text>
              ) : null}
            </Button>
          ))}
        </div>
      ) : null}
      {writing ? (
        <OtherAnswer
          disabled={busy}
          onCancel={() => setWriting(false)}
          onSubmit={(text) => void settle("done", { text })}
        />
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Button
            disabled={busy}
            onClick={() => void settle("declined")}
            size="sm"
            variant="ghost"
          >
            <X />
            {approval ? t("agentRequest.deny") : t("agentRequest.decline")}
          </Button>
          {request.kind === "decision" ? (
            <Button
              disabled={busy}
              onClick={() => setWriting(true)}
              size="sm"
              variant="ghost"
            >
              {t("agentRequest.other")}
            </Button>
          ) : null}
          {approval
            ? choices
                .map((option, index) => (
                  <Button
                    disabled={busy}
                    key={option.id}
                    onClick={() => void settle("done", { option: option.id })}
                    size="sm"
                    variant={index === 0 ? "default" : "outline"}
                  >
                    {optionLabel(option)}
                  </Button>
                ))
                .reverse()
            : null}
          {choices.length === 0 ? (
            <Button
              disabled={busy}
              onClick={() => void settle("done")}
              size="sm"
            >
              <Check />
              {t("agentRequest.done")}
            </Button>
          ) : null}
        </div>
      )}
    </article>
  );
}
