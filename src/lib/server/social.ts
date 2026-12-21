import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { GRAPH } from "./meta";
import { integrationNotice, type Provider } from "./webhooks";

/**
 * Facebook Messenger + Instagram Direct Messages (official Meta APIs only).
 *
 * A message is NOT a lead: every inbound message lands in a social conversation (database function `crm_social_ingest`); a lead exists
 * only after staff convert the conversation or link an existing lead. Credentials are read from the server environment and never
 * returned to the browser, never logged and never stored in the database.
 */
export type SocialPlatform = "INSTAGRAM" | "FACEBOOK";
export const providerFor = (p: SocialPlatform): Provider => (p === "INSTAGRAM" ? "META_INSTAGRAM" : "META_FACEBOOK");
export const WINDOW_MS = 24 * 3_600_000, HUMAN_AGENT_WINDOW_MS = 7 * 24 * 3_600_000;

export const socialEnv = () => ({
  appSecret: process.env.META_APP_SECRET, verifyToken: process.env.META_MESSAGING_VERIFY_TOKEN || process.env.META_VERIFY_TOKEN,
  pageId: process.env.META_MESSAGING_PAGE_ID, igId: process.env.META_INSTAGRAM_ACCOUNT_ID, token: process.env.META_MESSAGING_PAGE_ACCESS_TOKEN,
  sendEnabled: process.env.META_MESSAGING_SEND_ENABLED === "true", humanAgent: process.env.META_HUMAN_AGENT_ENABLED === "true",
});
export const accountEnvId = (p: SocialPlatform) => (p === "INSTAGRAM" ? socialEnv().igId : socialEnv().pageId);

export interface SocialAttachment { kind: string; url?: string | null; mime?: string | null; name?: string | null }
/** One normalised Meta event. This (not the raw Meta body) is what is stored in webhook_events, so recovery never depends on Meta's payload shape. */
export type SocialEvent =
  | { type: "message"; platform: SocialPlatform; account: string; participant: string; direction: "INBOUND" | "OUTBOUND"; is_echo: boolean; mid: string; text: string | null; kind: string; attachments: SocialAttachment[]; ts: string }
  | { type: "receipt"; platform: SocialPlatform; account: string; participant: string; receipt: "delivery" | "read"; mids: string[]; watermark: string | null; ts: string };

const iso = (ms?: number | string) => { const n = Number(ms); return Number.isFinite(n) && n > 0 ? new Date(n < 1e12 ? n * 1000 : n).toISOString() : new Date().toISOString(); };
const KIND: Record<string, string> = { image: "image", video: "video", audio: "audio", file: "file", sticker: "sticker", share: "share", story_mention: "story_mention", reel: "share", ig_reel: "share", ig_post: "share", location: "location", fallback: "link", like_heart: "sticker" };

/** Pull every supported event out of a Meta webhook body. Unsupported entries (postbacks, reactions, edits) are skipped, never guessed. */
export function extractSocialEvents(body: any): SocialEvent[] {
  const platform: SocialPlatform | null = body?.object === "instagram" ? "INSTAGRAM" : body?.object === "page" ? "FACEBOOK" : null;
  if (!platform) return [];
  const out: SocialEvent[] = [];
  for (const entry of body.entry ?? []) {
    const account = String(entry?.id ?? ""); if (!account) continue;
    for (const m of entry.messaging ?? []) {
      const sender = String(m?.sender?.id ?? ""), recipient = String(m?.recipient?.id ?? ""); if (!sender || !recipient) continue;
      const ts = iso(m.timestamp ?? entry.time);
      if (m.message?.mid) {
        const echo = Boolean(m.message.is_echo) || sender === account;
        if (m.message.is_deleted || m.message.is_unsupported && !m.message.attachments) continue;
        const atts: SocialAttachment[] = (m.message.attachments ?? []).map((a: any) => ({ kind: KIND[a?.type] ?? "file", url: a?.payload?.url ?? null, mime: null, name: a?.payload?.title ?? null }));
        const text = typeof m.message.text === "string" && m.message.text.trim() ? m.message.text : null;
        const kind = atts.length && !text ? atts[0].kind : "text";
        if (!text && !atts.length) continue;
        out.push({ type: "message", platform, account, participant: echo ? recipient : sender, direction: echo ? "OUTBOUND" : "INBOUND", is_echo: echo, mid: String(m.message.mid), text, kind, attachments: atts, ts });
      } else if (m.delivery) {
        out.push({ type: "receipt", platform, account, participant: recipient === account ? sender : recipient, receipt: "delivery", mids: (m.delivery.mids ?? []).map(String), watermark: m.delivery.watermark ? iso(m.delivery.watermark) : null, ts });
      } else if (m.read) {
        out.push({ type: "receipt", platform, account, participant: recipient === account ? sender : recipient, receipt: "read", mids: m.read.mid ? [String(m.read.mid)] : [], watermark: m.read.watermark ? iso(m.read.watermark) : ts, ts });
      }
    }
  }
  return out;
}
/** Stable idempotency key: the message id for messages, a watermark key for receipts. */
export const eventKey = (e: SocialEvent) => (e.type === "message" ? e.mid : `${e.receipt}:${e.account}:${e.participant}:${e.watermark ?? e.mids.join(",")}`.slice(0, 200));

class GraphError extends Error {
  constructor(message: string, public code?: number, public subcode?: number, public status?: number) { super(message); }
  get expired() { return this.code === 190 || this.status === 401; }
  get permission() { return this.expired || this.code === 10 || this.code === 200 || (this.code != null && this.code >= 200 && this.code < 300); }
  get rateLimited() { return [4, 17, 32, 613].includes(this.code ?? -1) || this.status === 429; }
}
export { GraphError };

async function graph(path: string, init: { method?: string; body?: unknown; token?: string; query?: Record<string, string> } = {}) {
  const token = init.token ?? socialEnv().token;
  if (!token) throw Object.assign(new Error("META_MESSAGING_PAGE_ACCESS_TOKEN is not configured"), { notConfigured: true });
  const url = new URL(`${GRAPH()}/${path.replace(/^\//, "")}`); for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 12_000);
  try {
    const res = await fetch(url, { method: init.method ?? "GET", signal: ctl.signal, cache: "no-store", headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new GraphError(`Meta Graph API: ${String(j?.error?.message ?? `HTTP ${res.status}`).slice(0, 200)}`, j?.error?.code, j?.error?.error_subcode, res.status);
    return j;
  } finally { clearTimeout(t); }
}

/** An expired / revoked / under-permissioned token is surfaced on the integration card and to administrators — never silently retried forever. */
async function flagCredential(platform: SocialPlatform, e: unknown) {
  if (e instanceof GraphError && e.permission) await integrationNotice(providerFor(platform), "PERMISSION_REQUIRED", e.expired ? "The Meta access token has expired or was revoked. Generate a new Page access token and update META_MESSAGING_PAGE_ACCESS_TOKEN." : e.message);
}

/** Resolve the authorised SRU account for an event: it must be the configured Page / Instagram account (or one already registered and active). */
async function ensureAccount(e: SocialEvent): Promise<boolean> {
  const configured = accountEnvId(e.platform);
  if (configured && configured === e.account) {
    const r = await supabaseAdmin().rpc("crm_social_upsert_account", { p: { platform: e.platform, external_id: e.account, display_name: e.platform === "INSTAGRAM" ? "sruraipurofficial" : null, username: e.platform === "INSTAGRAM" ? "sruraipurofficial" : null } });
    if (r.error) throw new Error(`account registration failed: ${r.error.code ?? ""}`);
    return true;
  }
  const { data } = await supabaseAdmin().from("social_accounts").select("id").eq("platform", e.platform).eq("external_id", e.account).eq("is_active", true).maybeSingle();
  return Boolean(data);
}

export interface SocialOutcome { ignored?: boolean; conversationId?: string | null; duplicate?: boolean }
/** Idempotent and retry-safe: the whole path is database-deduped on the Meta message id. Throws on infrastructure failure so the event stays FAILED and is retried. */
export async function processSocialEvent(e: SocialEvent): Promise<SocialOutcome> {
  const db = supabaseAdmin();
  if (!(await ensureAccount(e))) return { ignored: true };                              // not an SRU account: never stored, never retried
  if (e.type === "receipt") {
    const r = await db.rpc("crm_social_receipt", { p: { platform: e.platform, account_external_id: e.account, participant_id: e.participant, kind: e.receipt, message_ids: e.mids, watermark: e.watermark } });
    if (r.error) throw new Error(`receipt failed: ${r.error.code ?? r.error.message}`);
    return {};
  }
  const r = await db.rpc("crm_social_ingest", { p: { platform: e.platform, account_external_id: e.account, participant_id: e.participant, message_id: e.mid, direction: e.direction, is_echo: e.is_echo, kind: e.kind, body: e.text, attachments: e.attachments, timestamp: e.ts } });
  if (r.error) { if (/not an authorised/i.test(r.error.message)) return { ignored: true }; throw new Error(`ingest failed: ${r.error.code ?? ""} ${r.error.message}`.slice(0, 300)); }
  const out = r.data as { duplicate?: boolean; conversation_id?: string; new_conversation?: boolean; needs_profile?: boolean };
  if (!out.duplicate && out.conversation_id && (out.new_conversation || out.needs_profile) && e.direction === "INBOUND") await enrichProfile(e.platform, e.participant, out.conversation_id);
  return { conversationId: out.conversation_id ?? null, duplicate: Boolean(out.duplicate) };
}

/** Best-effort sender name / username. Never fails the event: the enquiry is already stored; the name is a convenience. */
export async function enrichProfile(platform: SocialPlatform, participant: string, conversationId: string) {
  try {
    const p = await graph(participant, { query: { fields: platform === "INSTAGRAM" ? "name,username" : "first_name,last_name" } });
    const name = platform === "INSTAGRAM" ? p.name : [p.first_name, p.last_name].filter(Boolean).join(" ");
    await supabaseAdmin().rpc("crm_social_set_profile", { p_conversation: conversationId, p_name: name || null, p_username: p.username ?? null });
  } catch { /* profile lookups are optional (permissions / privacy settings) */ }
}

export type SendBlock = "send_disabled" | "not_configured" | "test" | "window_closed" | "status";
/** Whether a reply may be sent right now. The same rules are shown in the composer so staff are never surprised. */
export function replyAllowance(c: { is_test: boolean; last_inbound_at: string | null }, now = Date.now()): { ok: true; tag: "RESPONSE" | "HUMAN_AGENT"; expiresAt: number | null } | { ok: false; reason: SendBlock; message: string } {
  const env = socialEnv();
  if (c.is_test) return { ok: false, reason: "test", message: "This is a test conversation: outbound messages are disabled." };
  if (!env.sendEnabled) return { ok: false, reason: "send_disabled", message: "Replying from the CRM is switched off (META_MESSAGING_SEND_ENABLED is not true). Reply in the Instagram / Messenger app for now." };
  if (!env.token) return { ok: false, reason: "not_configured", message: "The Meta access token is not configured, so replies cannot be sent from the CRM." };
  const last = c.last_inbound_at ? new Date(c.last_inbound_at).getTime() : 0;
  if (last && now - last < WINDOW_MS) return { ok: true, tag: "RESPONSE", expiresAt: last + WINDOW_MS };
  if (last && env.humanAgent && now - last < HUMAN_AGENT_WINDOW_MS) return { ok: true, tag: "HUMAN_AGENT", expiresAt: last + HUMAN_AGENT_WINDOW_MS };
  return { ok: false, reason: "window_closed", message: env.humanAgent ? "The 7-day messaging window has closed. The student must message again before you can reply." : "The 24-hour messaging window has closed. The student must message again before you can reply." };
}

/** Send one text message with the official Send API. Returns Meta's message id. */
export async function sendSocialMessage(platform: SocialPlatform, participant: string, text: string, tag: "RESPONSE" | "HUMAN_AGENT") {
  const env = socialEnv(); const account = platform === "INSTAGRAM" ? env.igId : env.pageId;
  if (!account) throw Object.assign(new Error(platform === "INSTAGRAM" ? "META_INSTAGRAM_ACCOUNT_ID is not configured" : "META_MESSAGING_PAGE_ID is not configured"), { notConfigured: true });
  try {
    // Instagram messaging through "Instagram API with Facebook Login" is sent via the linked Page's /messages edge.
    const j = await graph(`${env.pageId ?? account}/messages`, { method: "POST", body: { recipient: { id: participant }, message: { text }, messaging_type: tag === "HUMAN_AGENT" ? "MESSAGE_TAG" : "RESPONSE", ...(tag === "HUMAN_AGENT" ? { tag: "HUMAN_AGENT" } : {}) } });
    return { mid: (j.message_id ?? null) as string | null };
  } catch (e) { await flagCredential(platform, e); throw e; }
}

/** Human-safe failure text for the message row (no tokens, no raw payloads). */
export function describeSendError(e: unknown): string {
  if (e instanceof GraphError) {
    if (e.expired) return "The Meta access token has expired. An administrator must renew it.";
    if (e.rateLimited) return "Meta is rate-limiting messages right now. Try again in a few minutes.";
    if (e.code === 10 || e.code === 551 || e.code === 2018278 || e.subcode === 2534022) return "Meta does not allow a reply to this person right now (outside the messaging window or no permission).";
    return e.message.slice(0, 200);
  }
  return ((e as Error).message ?? "Send failed").slice(0, 200);
}

/** Live evidence for the integration cards. Only claims what the Graph API actually confirmed. */
export async function verifySocial(platform: SocialPlatform) {
  const env = socialEnv(); const checks: { key: string; ok: boolean | null; detail: string }[] = [];
  const need = platform === "INSTAGRAM" ? ["META_APP_SECRET", "META_MESSAGING_VERIFY_TOKEN or META_VERIFY_TOKEN", "META_MESSAGING_PAGE_ACCESS_TOKEN", "META_MESSAGING_PAGE_ID", "META_INSTAGRAM_ACCOUNT_ID"] : ["META_APP_SECRET", "META_MESSAGING_VERIFY_TOKEN or META_VERIFY_TOKEN", "META_MESSAGING_PAGE_ACCESS_TOKEN", "META_MESSAGING_PAGE_ID"];
  const have = [env.appSecret, env.verifyToken, env.token, env.pageId, ...(platform === "INSTAGRAM" ? [env.igId] : [])];
  const missing = need.filter((_, i) => !have[i]);
  if (missing.length) return { status: "NOT_CONFIGURED" as const, message: `Not set: ${missing.join(", ")}.`, checks };
  try {
    const me = await graph(`${env.pageId}`, { query: { fields: "id,name" } });
    checks.push({ key: "page_token", ok: me.id === env.pageId, detail: me.id === env.pageId ? `Token is valid for Page “${String(me.name ?? "").slice(0, 60)}”` : "Token belongs to a different Page than META_MESSAGING_PAGE_ID" });
    if (me.id !== env.pageId) return { status: "PERMISSION_REQUIRED" as const, message: "The access token belongs to a different Page than META_MESSAGING_PAGE_ID.", checks };
    if (platform === "FACEBOOK") {
      const s = await graph(`${env.pageId}/subscribed_apps`).catch((e) => { checks.push({ key: "subscribed_apps", ok: false, detail: (e as Error).message }); return null; });
      const fields: string[] = (s?.data ?? []).flatMap((a: any) => a.subscribed_fields ?? []);
      if (s) checks.push({ key: "subscribed_apps", ok: fields.includes("messages"), detail: fields.includes("messages") ? "The Page is subscribed to “messages”" : "The Page is not subscribed to “messages” — use “Subscribe webhook”" });
      if (!fields.includes("messages")) return { status: "PERMISSION_REQUIRED" as const, message: "Token is valid, but the Page is not subscribed to messages.", checks };
    } else {
      const ig = await graph(`${env.pageId}`, { query: { fields: "instagram_business_account{id,username}" } }).catch((e) => { checks.push({ key: "instagram_link", ok: false, detail: (e as Error).message }); return null; });
      const linked = ig?.instagram_business_account;
      if (ig) checks.push({ key: "instagram_link", ok: linked?.id === env.igId, detail: linked?.id === env.igId ? `Linked Instagram account @${String(linked.username ?? "").slice(0, 40)}` : "The Page is not linked to META_INSTAGRAM_ACCOUNT_ID" });
      if (linked?.id !== env.igId) return { status: "PERMISSION_REQUIRED" as const, message: "The Page is not linked to the configured Instagram professional account.", checks };
      checks.push({ key: "webhook", ok: null, detail: "Instagram webhook subscriptions are app-level and cannot be read with a Page token. They are confirmed when the first event arrives." });
    }
    return { status: "VERIFIED" as const, message: "Credentials verified with Meta.", checks };
  } catch (e) {
    const g = e instanceof GraphError ? e : null;
    return { status: g?.permission ? ("PERMISSION_REQUIRED" as const) : ("CONNECTION_ERROR" as const), message: describeSendError(e), checks };
  }
}

/** Admin action: subscribe the Page to the messaging fields (official `subscribed_apps` edge). */
export async function subscribePage() {
  const env = socialEnv(); if (!env.pageId) throw new Error("META_MESSAGING_PAGE_ID is not configured");
  await graph(`${env.pageId}/subscribed_apps`, { method: "POST", body: { subscribed_fields: ["messages", "messaging_postbacks", "message_deliveries", "message_reads", "message_echoes"] } });
}

/**
 * Bounded, idempotent historical sync through the Conversations API. Imports messages flagged `historical` (no unread counts, no
 * notifications, no status changes). Never run automatically: an administrator starts it, and it needs `pages_read_engagement` etc.
 */
export async function syncHistory(platform: SocialPlatform, opts: { maxConversations?: number; maxMessages?: number } = {}) {
  const env = socialEnv(); const account = platform === "INSTAGRAM" ? env.igId : env.pageId;
  if (!env.pageId || !account) throw new Error("The messaging account is not configured");
  const maxConv = Math.min(opts.maxConversations ?? 25, 100), maxMsg = Math.min(opts.maxMessages ?? 25, 100);
  const j = await graph(`${env.pageId}/conversations`, { query: { platform: platform === "INSTAGRAM" ? "instagram" : "messenger", limit: String(maxConv), fields: `participants,updated_time,messages.limit(${maxMsg}){id,message,from,to,created_time,attachments{id,mime_type,name,image_data,file_url}}` } });
  const db = supabaseAdmin(); let conversations = 0, messages = 0, duplicates = 0;
  if (!(await ensureAccount({ type: "message", platform, account, participant: "x", direction: "INBOUND", is_echo: false, mid: "x", text: null, kind: "text", attachments: [], ts: "" }))) throw new Error("This account is not registered");
  for (const c of j.data ?? []) {
    conversations++;
    for (const m of [...(c.messages?.data ?? [])].reverse()) {
      const fromId = String(m.from?.id ?? ""); const outbound = fromId === account;
      const other = outbound ? (m.to?.data?.[0] ?? c.participants?.data?.find((x: any) => String(x.id) !== account)) : m.from;
      if (!other?.id || !m.id) continue;
      const atts: SocialAttachment[] = (m.attachments?.data ?? []).map((a: any) => ({ kind: a.mime_type?.startsWith("image") ? "image" : a.mime_type?.startsWith("video") ? "video" : a.mime_type?.startsWith("audio") ? "audio" : "file", url: a.file_url ?? a.image_data?.url ?? null, mime: a.mime_type ?? null, name: a.name ?? null }));
      const r = await db.rpc("crm_social_ingest", { p: { platform, account_external_id: account, participant_id: String(other.id), participant_name: other.name ?? null, participant_username: other.username ?? null, message_id: String(m.id), direction: outbound ? "OUTBOUND" : "INBOUND", is_echo: outbound, kind: !m.message && atts.length ? atts[0].kind : "text", body: m.message || null, attachments: atts, timestamp: m.created_time, historical: true } });
      if (r.error) throw new Error(`sync ingest failed: ${r.error.code ?? ""}`);
      if ((r.data as { duplicate?: boolean } | null)?.duplicate) duplicates++; else messages++;
    }
  }
  await db.from("integration_settings").update({ config: { last_history_sync_at: new Date().toISOString(), last_history_sync: { conversations, messages, duplicates } } }).eq("provider", providerFor(platform));
  return { conversations, messages, duplicates };
}

/** Attachment hosts Meta serves media from. Anything else is refused (no open proxy / SSRF). */
export const ATTACHMENT_HOSTS = [/\.fbcdn\.net$/i, /\.cdninstagram\.com$/i, /^lookaside\.fbsbx\.com$/i, /\.fbsbx\.com$/i, /^scontent[\w.-]*\.xx\.fbcdn\.net$/i];
export const attachmentHostOk = (url: string) => { try { const u = new URL(url); return u.protocol === "https:" && ATTACHMENT_HOSTS.some((r) => r.test(u.hostname)); } catch { return false; } };
