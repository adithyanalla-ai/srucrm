"use client";
import { MessagesSquare } from "lucide-react";
import { Section, Stat, StatGrid } from "@/components/dashboard/parts";
import { fmtDuration, useSocialStats } from "@/hooks/useSocial";
import { num } from "@/lib/utils";

/** Social enquiries (Instagram / Facebook conversations). Conversations, not messages and not leads: confirmed leads are counted separately above. */
export function SocialDashboard({ args, admin }: { args: { p_from: string; p_to: string; p_scope: string }; admin: boolean }) {
  const q = useSocialStats(args); const s = q.data; const L = `${admin ? "/admin" : "/counsellor"}/social-inbox`;
  return (
    <Section title="Social enquiries" subtitle="Instagram and Facebook conversations — an enquiry is not a lead until it is converted" action={<MessagesSquare className="h-4 w-4 text-app-muted" aria-hidden />}>
      {q.isLoading ? <div className="skeleton h-20" aria-hidden /> : q.error || !s ? <p className="text-sm text-app-muted" data-testid="social-unavailable">Social enquiry figures are not available yet — the database update for the Social Inbox (migration 0027) has not been applied.</p> :
        <div data-testid="social-stats"><StatGrid>
          <Stat label="Social enquiries" value={num(s.total)} sub="conversations in this period" href={L} />
          <Stat label="Instagram" value={num(s.instagram)} href={`${L}?filter=instagram`} />
          <Stat label="Facebook" value={num(s.facebook)} href={`${L}?filter=facebook`} />
          <Stat label="Unread" value={num(s.unread)} sub="conversations with new messages" href={`${L}?filter=unread`} tone={s.unread ? "orange" : undefined} />
          {admin && <Stat label="Unassigned" value={num(s.unassigned)} href={`${L}?filter=unassigned`} tone={s.unassigned ? "red" : undefined} />}
          <Stat label="Awaiting response" value={num(s.awaiting_response)} sub="the student wrote last" href={`${L}?filter=awaiting`} tone={s.awaiting_response ? "orange" : undefined} />
          <Stat label="Qualified" value={num(s.qualified)} sub="not yet converted" href={`${L}?filter=qualified`} />
          <Stat label="Converted to leads" value={num(s.converted)} sub="confirmed student leads" href={`${L}?filter=converted`} tone="green" />
          <Stat label="Avg first response" value={fmtDuration(s.avg_first_response_seconds)} sub={s.avg_first_response_seconds == null ? "no replies yet" : "from first message to first reply"} />
        </StatGrid></div>}
    </Section>
  );
}
