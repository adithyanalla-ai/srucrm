-- 0021: website lead integration — descriptive source detail for website enquiries.
-- Additive and idempotent. No table, column, policy or grant changes; no existing record is touched.
--
-- The service role deliberately has only SELECT on public.leads (see 0010), so the application cannot tag a lead itself. The tag is therefore applied inside the
-- existing server-only ingestion entry point, in the SAME transaction as the ingest. crm_ingest_lead() was a one-line wrapper around _ingest_core(); it stays one,
-- plus a fixed, parameter-free tag for channel WEBSITE. CREATE OR REPLACE preserves the existing owner and ACL (execute stays revoked from public/anon/authenticated).
--   * A NEW website enquiry gets source_detail = 'SRU Admissions Website' on its lead_enquiries row.
--   * A NEW lead (not a repeat) also gets it on public.leads. An existing student's original value is never overwritten (only NULL is filled).
--   * Idempotent replays (duplicate_event) change nothing.
create or replace function public.crm_ingest_lead(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare res jsonb;
begin
  res := public._ingest_core(p, null, true);
  if upper(coalesce(p ->> 'channel', '')) = 'WEBSITE' and not coalesce((res ->> 'duplicate_event')::boolean, false) then
    if res ->> 'enquiry_id' is not null then
      update public.lead_enquiries set source_detail = 'SRU Admissions Website' where id = (res ->> 'enquiry_id')::uuid and source_detail is null;
    end if;
    if coalesce((res ->> 'is_new')::boolean, false) and res ->> 'lead_id' is not null then
      update public.leads set source_detail = 'SRU Admissions Website' where id = (res ->> 'lead_id')::uuid and source_detail is null;
    end if;
  end if;
  return res;
end $$;

notify pgrst, 'reload schema';
