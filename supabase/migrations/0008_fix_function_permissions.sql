-- Permanent fix for "permission denied for function ..." errors on the dashboards.
--
-- Cause: migration 0006 revoked EXECUTE from PUBLIC on every function that existed at that point. The analytics functions from
-- migration 0005 (and the helper they call) relied on the implicit PUBLIC grant and were never granted to `authenticated`.
--
-- Safe to apply on a database where the four manual grants were already run: GRANT/REVOKE here are idempotent and only touch
-- the functions named below. No tables, rows, policies or RLS settings are changed. Nothing is granted to anon or PUBLIC.
--
-- Access model for the functions granted here:
--   * SECURITY INVOKER analytics (dashboard_stats, chart_data, source_analytics, campaign_performance, nav_counts):
--     run under the caller's RLS, so a counsellor sees only their own leads and an administrator sees everything.
--   * SECURITY DEFINER admin-only (team_snapshot, team_performance): each begins with `perform public._require_admin()`,
--     so a counsellor who calls them gets "Administrator permission required" (errcode 42501) and no data.
--   * _ist_day_start: pure date helper called by the invoker analytics functions above (invokers need EXECUTE on it).
-- Deliberately NOT granted: _require_admin/_require_active/_notify*/_audit/_log_activity/_assign_one/_auto_assign/_ingest_core/
-- _upsert_campaign/_refresh_next_follow_up, crm_ingest_*, crm_record_whatsapp_outbound, crm_update_whatsapp_status,
-- crm_run_reminders, crm_cron_run, crm_cron_call (service role / database owner only), and anything in vault, cron or net.

revoke execute on function
  public.crm_dashboard_stats(timestamptz, timestamptz), public.crm_chart_data(timestamptz, timestamptz),
  public.crm_source_analytics(timestamptz, timestamptz), public.crm_campaign_performance(timestamptz, timestamptz),
  public.crm_nav_counts(), public.crm_team_snapshot(), public.crm_team_performance(timestamptz, timestamptz),
  public._ist_day_start(timestamptz)
from public, anon;

grant execute on function
  public.crm_dashboard_stats(timestamptz, timestamptz), public.crm_chart_data(timestamptz, timestamptz),
  public.crm_source_analytics(timestamptz, timestamptz), public.crm_campaign_performance(timestamptz, timestamptz),
  public.crm_nav_counts(), public.crm_team_snapshot(), public.crm_team_performance(timestamptz, timestamptz),
  public._ist_day_start(timestamptz)
to authenticated, service_role;
