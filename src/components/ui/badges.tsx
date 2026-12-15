import { cn } from "@/lib/utils";
import { OUTCOME_MAP, PRIORITY_MAP, SOURCE_MAP, STAGE_MAP, TONES, type CallOutcome, type Priority, type Source, type Stage, type Tone } from "@/lib/constants";

export function Badge({ tone = "neutral", children, className, dot }: { tone?: Tone; children: React.ReactNode; className?: string; dot?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset", TONES[tone], className)}>
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />}{children}
    </span>
  );
}
export const StageBadge = ({ stage }: { stage: Stage }) => <Badge tone={STAGE_MAP[stage].tone} dot>{STAGE_MAP[stage].label}</Badge>;
export const PriorityBadge = ({ priority }: { priority: Priority }) => <Badge tone={PRIORITY_MAP[priority].tone}>{PRIORITY_MAP[priority].label}</Badge>;
export const OutcomeBadge = ({ outcome }: { outcome: CallOutcome }) => <Badge tone={OUTCOME_MAP[outcome].tone}>{OUTCOME_MAP[outcome].label}</Badge>;
export function SourceBadge({ source, platform }: { source: Source; platform?: string | null }) {
  const s = SOURCE_MAP[source];
  const label = source === "META" && platform ? `Meta · ${platform[0].toUpperCase()}${platform.slice(1)}` : s.label;
  return <span className={cn("inline-flex items-center whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset", s.cls)}>{label}</span>;
}
