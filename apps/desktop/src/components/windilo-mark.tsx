import { cn } from "@/lib";

export type WindiloMarkMotion = "replying" | "thinking" | "working";

const MOTION_CLASS_NAMES: Record<WindiloMarkMotion, string> = {
  replying: "windilo-mark-replying",
  thinking: "windilo-mark-thinking",
  working: "windilo-mark-working",
};

interface WindiloMarkProps {
  className?: string;
  interactive?: boolean;
  motion?: WindiloMarkMotion;
  onWorkingCycleComplete?: () => void;
}

export function WindiloMark({
  className,
  interactive = false,
  motion,
  onWorkingCycleComplete,
}: WindiloMarkProps) {
  return (
    <svg
      aria-hidden="true"
      className={cn(
        "text-brand-mark",
        interactive && "windilo-mark-live",
        motion && MOTION_CLASS_NAMES[motion],
        className,
      )}
      fill="none"
      onAnimationIteration={(event) => {
        if (event.animationName === "windilo-mark-redraw") {
          onWorkingCycleComplete?.();
        }
      }}
      role="presentation"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth={2.75}
      viewBox="0 0 24 24"
    >
      <path
        className="windilo-mark-body"
        d="M16 7.25h-5.25A3.25 3.25 0 0 0 7.5 10.5v3.25a3.25 3.25 0 0 0 3.25 3.25h.5"
        pathLength={1}
      />
      <path
        className="windilo-mark-caret"
        d="M14.25 13.5h2.25"
        pathLength={1}
      />
    </svg>
  );
}
