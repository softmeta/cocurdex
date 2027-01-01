import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { IconButton, Text } from "@/components/ui";
import { useApplicationRules } from "@/features/personal";

/** What the user settled for single tools; clearing one goes back to the assistant's level. */
export function ApplicationRules({ personaId }: { personaId: string }) {
  const { t } = useTranslation("personal");
  const { rules, reset } = useApplicationRules(personaId);
  return rules.map((rule) => (
    <div
      className="flex items-center gap-2 px-2.5 py-1.5"
      key={`${rule.connectionId}:${rule.tool}`}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-body">
          {`${rule.applicationName} · ${rule.tool}`}
        </span>
        <Text size="meta" tone="muted">
          {rule.rule === "allow"
            ? t("overview.rule.allow")
            : t("overview.rule.ask")}
        </Text>
      </span>
      <IconButton
        aria-label={t("overview.rule.reset")}
        onClick={() =>
          void reset(rule).catch((error: unknown) =>
            toast.error(error instanceof Error ? error.message : String(error)),
          )
        }
        size="xs"
      >
        <X />
      </IconButton>
    </div>
  ));
}
