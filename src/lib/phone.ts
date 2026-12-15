/** Indian mobile normalisation → E.164 (+91XXXXXXXXXX). Mirrors public._norm_mobile() in the database. */
export function normaliseIndianMobile(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = String(raw).replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return d.length === 10 && /^[6-9]/.test(d) ? `+91${d}` : null;
}
