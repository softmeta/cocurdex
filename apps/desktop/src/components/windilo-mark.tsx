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
      strokeLinejoin="round"
      strokeWidth={2.1}
      viewBox="0 0 24 24"
    >
      <path
        className="windilo-mark-body"
        d="M5.67 10.67C4.54 14.09 4.92 16.74 7 16.74C9.28 16.74 10.8 14.09 11.75 11.05"
        pathLength={1}
      />
      <path
        className="windilo-mark-gust"
        d="M11.75 11.05C10.61 14.47 10.99 16.74 13.26 16.74C16.3 16.74 18.96 13.33 18.96 10.48C18.96 8.39 17.44 7.26 15.16 7.26"
        pathLength={1}
      />
    </svg>
  );
}
