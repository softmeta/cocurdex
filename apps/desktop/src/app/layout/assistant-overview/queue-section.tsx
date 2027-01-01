import type {
  AssistantGoalRecord,
  PersonalAgentRecord,
} from "@cocurdex/shared";
import { Pause, Play } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  Text,
} from "@/components/ui";
import {
  personalApi,
  revalidatePersonalAgents,
  useAssistantQueue,
} from "@/features/personal";
import { GoalRow } from "./goal-row";
import { OverviewSection } from "./overview-section";

function PausedNote({ text, onResume }: { text: string; onResume(): void }) {
  const { t } = useTranslation("personal");
  return (
    <div className="flex items-center justify-between gap-2 py-1 ps-2.5">
      <Text size="meta" tone="muted">
        {text}
      </Text>
      <Button onClick={onResume} size="sm" variant="ghost">
        <Play />
        {t("goal.queue.resume")}
      </Button>
    </div>
  );
}

/** What starts by itself once there is room. Pausing stops new starts; running work goes on. */
export function QueueSection({
  goals,
  persona,
  onChanged,
  onOpenSession,
}: {
  goals: readonly AssistantGoalRecord[];
  persona: PersonalAgentRecord;
  onChanged(): void;
  onOpenSession(sessionId: string): void;
}) {
  const { t } = useTranslation("personal");
  const queue = useAssistantQueue();
  const ownPaused = persona.queuePausedAt !== null;
  const run = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };
  const pauseOwn = (queuePaused: boolean) =>
    void run(async () => {
      await personalApi.update({ id: persona.id, queuePaused });
      await revalidatePersonalAgents();
    });
  const pauseAll = (paused: boolean) => void run(() => queue.setPaused(paused));
  if (goals.length === 0 && !ownPaused && !queue.paused) return null;
  return (
    <OverviewSection
      action={
        ownPaused && queue.paused ? null : (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <IconButton aria-label={t("goal.queue.pause")} size="xs" />
              }
            >
              <Pause />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {ownPaused ? null : (
                <DropdownMenuItem onClick={() => pauseOwn(true)}>
                  {t("goal.queue.pauseOwn")}
                </DropdownMenuItem>
              )}
              {queue.paused ? null : (
                <DropdownMenuItem onClick={() => pauseAll(true)}>
                  {t("goal.queue.pauseAll")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )
      }
      title={t("goal.queue.title")}
    >
      {queue.paused ? (
        <PausedNote
          onResume={() => pauseAll(false)}
          text={t("goal.queue.pausedAll")}
        />
      ) : null}
      {ownPaused ? (
        <PausedNote
          onResume={() => pauseOwn(false)}
          text={t("goal.queue.pausedOwn")}
        />
      ) : null}
      {goals.map((goal) => (
        <GoalRow
          goal={goal}
          key={goal.issueId}
          onChanged={onChanged}
          onOpenSession={onOpenSession}
        />
      ))}
    </OverviewSection>
  );
}
