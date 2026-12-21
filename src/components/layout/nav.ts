import { BarChart3, BellRing, BookOpenCheck, CalendarDays, CheckCircle2, ClipboardList, Copy, FileBarChart, FileSpreadsheet, History, Inbox, KanbanSquare, LayoutDashboard, ListChecks, MessageCircle, MessagesSquare, PhoneCall, Plug, Settings, ShieldCheck, TrendingUp, UserCircle, UserPlus, Users, UsersRound, Megaphone, UserCheck, Sparkles, type LucideIcon } from "lucide-react";

export interface NavItem { label: string; href: string; icon: LucideIcon; count?: "unassigned" | "overdue" | "unread_messages" | "unread_notifications" | "new_leads" | "due_today" | "duplicates" | "unread_social"; countTone?: "red" | "orange" }
export interface NavGroup { title?: string; items: NavItem[] }

export const ADMIN_NAV: NavGroup[] = [
  { title: "Overview", items: [{ label: "Dashboard", href: "/admin/dashboard", icon: LayoutDashboard }] },
  { title: "Lead Management", items: [
    { label: "All Leads", href: "/admin/leads", icon: Users },
    { label: "New Leads", href: "/admin/leads?view=new", icon: Sparkles, count: "new_leads", countTone: "orange" },
    { label: "Unassigned Leads", href: "/admin/leads/unassigned", icon: UserPlus, count: "unassigned", countTone: "red" },
    { label: "Assigned Leads", href: "/admin/leads?view=assigned", icon: UserCheck },
    { label: "Lead Pipeline", href: "/admin/pipeline", icon: KanbanSquare },
    { label: "Follow-ups", href: "/admin/follow-ups", icon: ListChecks, count: "overdue", countTone: "red" },
    { label: "Duplicate Review", href: "/admin/leads/duplicates", icon: Copy, count: "duplicates", countTone: "orange" },
    { label: "Import History", href: "/admin/import-history", icon: History },
  ] },
  { title: "Communication", items: [
    { label: "Social Inbox", href: "/admin/social-inbox", icon: MessagesSquare, count: "unread_social", countTone: "orange" },
    { label: "WhatsApp Inbox", href: "/admin/whatsapp", icon: MessageCircle, count: "unread_messages", countTone: "orange" },
    { label: "Call History", href: "/admin/calls", icon: PhoneCall },
  ] },
  { title: "Team Management", items: [
    { label: "Counsellors", href: "/admin/counsellors", icon: UsersRound },
    { label: "Lead Assignment", href: "/admin/assignments", icon: ClipboardList },
    { label: "Team Performance", href: "/admin/team-performance", icon: TrendingUp },
  ] },
  { title: "Admissions", items: [
    { label: "Applications", href: "/admin/applications", icon: BookOpenCheck },
    { label: "Confirmed Admissions", href: "/admin/admissions", icon: CheckCircle2 },
  ] },
  { title: "Analytics", items: [
    { label: "Lead Sources", href: "/admin/analytics", icon: BarChart3 },
    { label: "Campaign Performance", href: "/admin/analytics/campaigns", icon: Megaphone },
    { label: "Reports", href: "/admin/reports", icon: FileBarChart },
  ] },
  { title: "System", items: [
    { label: "Notifications", href: "/admin/notifications", icon: BellRing, count: "unread_notifications", countTone: "orange" },
    { label: "Integrations", href: "/admin/integrations", icon: Plug },
    { label: "Import & Export", href: "/admin/import-export", icon: FileSpreadsheet },
    { label: "Settings", href: "/admin/settings", icon: Settings },
    { label: "Audit Logs", href: "/admin/audit-logs", icon: ShieldCheck },
  ] },
];

export const COUNSELLOR_NAV: NavGroup[] = [
  { items: [
    { label: "My Dashboard", href: "/counsellor/dashboard", icon: LayoutDashboard },
    { label: "My Leads", href: "/counsellor/leads", icon: Users },
    { label: "New Leads", href: "/counsellor/leads?view=new", icon: Sparkles, count: "new_leads", countTone: "orange" },
    { label: "Today's Follow-ups", href: "/counsellor/follow-ups?tab=today", icon: ListChecks, count: "due_today", countTone: "orange" },
    { label: "Overdue Follow-ups", href: "/counsellor/follow-ups?tab=overdue", icon: History, count: "overdue", countTone: "red" },
    { label: "Applications", href: "/counsellor/applications", icon: BookOpenCheck },
    { label: "Calendar", href: "/counsellor/calendar", icon: CalendarDays },
    { label: "Social Inbox", href: "/counsellor/social-inbox", icon: MessagesSquare, count: "unread_social", countTone: "orange" },
    { label: "WhatsApp Inbox", href: "/counsellor/inbox", icon: Inbox, count: "unread_messages", countTone: "orange" },
    { label: "My Performance", href: "/counsellor/performance", icon: TrendingUp },
    { label: "Profile", href: "/counsellor/profile", icon: UserCircle },
  ] },
];

export const COUNSELLOR_MOBILE_NAV: NavItem[] = [
  { label: "Home", href: "/counsellor/dashboard", icon: LayoutDashboard },
  { label: "Leads", href: "/counsellor/leads", icon: Users, count: "new_leads", countTone: "orange" },
  { label: "Follow-ups", href: "/counsellor/follow-ups", icon: ListChecks, count: "overdue", countTone: "red" },
  { label: "Inbox", href: "/counsellor/inbox", icon: MessageCircle, count: "unread_messages", countTone: "orange" },
  { label: "Profile", href: "/counsellor/profile", icon: UserCircle },
];
