import { ArrowUpRight, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Text,
} from "@/components/ui";

export function OverviewSection({
  title,
  action,
  collapsed = false,
  children,
}: {
  title: string;
  action?: ReactNode;
  /** Starts closed behind its title; what is inside is only loaded once it opens. */
  collapsed?: boolean;
  children: ReactNode;
}) {
  const body = (
    <div className="rounded-card bg-settings-surface px-2 py-1">{children}</div>
  );
  if (collapsed) {
    return (
      <section aria-label={title}>
        <Collapsible className="flex flex-col gap-2">
          <CollapsibleTrigger className="group flex w-fit items-center gap-1 rounded-control text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronRight className="size-3.5 transition-transform group-data-panel-open:rotate-90 motion-reduce:transition-none rtl:rotate-180" />
            {title}
          </CollapsibleTrigger>
          <CollapsibleContent>{body}</CollapsibleContent>
        </Collapsible>
      </section>
    );
  }
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <div className="flex min-h-5 items-center justify-between gap-2">
        <Text size="meta" tone="muted">
          {title}
        </Text>
        {action}
      </div>
      {body}
    </section>
  );
}

export function OverviewRow({
  title,
  detail,
  icon,
  onClick,
  sessionId,
  routineId,
}: {
  title: string;
  detail?: string | null;
  icon: ReactNode;
  onClick(): void;
  sessionId?: string;
  routineId?: string;
}) {
  return (
    <Button
      variant="ghost"
      className="h-auto w-full justify-start gap-2 py-2 text-start font-normal"
      onClick={onClick}
      data-session-id={sessionId}
      data-routine-id={routineId}
    >
      {icon}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-body">{title}</span>
        {detail ? (
          <Text className="truncate" size="meta" tone="muted">
            {detail}
          </Text>
        ) : null}
      </span>
      <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
    </Button>
  );
}
