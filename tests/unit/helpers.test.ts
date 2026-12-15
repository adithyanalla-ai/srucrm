import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { normaliseIndianMobile } from "@/lib/phone";
import { classifyWebsiteAttribution } from "@/lib/attribution";
import { mapMetaFields } from "@/lib/server/meta";
import { bearerOk, safeEqual, verifyHmac } from "@/lib/server/webhooks";
import { websiteLeadSchema, manualLeadSchema, updateLeadSchema } from "@/lib/schemas";
import { filtersFromParams, paramsFromFilters } from "@/lib/leadQuery";
import { resolveRange } from "@/lib/dates";
import { istYmd } from "@/lib/utils";

describe("normaliseIndianMobile", () => {
  it.each([["98765 43210", "+919876543210"], ["+91 98765-43210", "+919876543210"], ["09876543210", "+919876543210"], ["919876543210", "+919876543210"]])("%s → %s", (i, o) => expect(normaliseIndianMobile(i)).toBe(o));
  it.each([["12345"], ["5876543210"], ["abcdefghij"], [""], [null]])("rejects %s", (i) => expect(normaliseIndianMobile(i as any)).toBeNull());
});

describe("classifyWebsiteAttribution", () => {
  it("paid Instagram click is Meta-attributed", () => expect(classifyWebsiteAttribution({ utm_source: "instagram", utm_medium: "paid_social" })).toEqual({ acquisition_source: "META", platform: "instagram" }));
  it("paid Facebook click is Meta-attributed", () => expect(classifyWebsiteAttribution({ utm_source: "facebook", utm_medium: "cpc" }).acquisition_source).toBe("META"));
  it("organic Instagram bio link stays Website", () => expect(classifyWebsiteAttribution({ utm_source: "instagram", utm_medium: "bio" }).acquisition_source).toBe("WEBSITE"));
  it("no UTM stays Website", () => expect(classifyWebsiteAttribution({}).acquisition_source).toBe("WEBSITE"));
  it("unrelated paid source stays Website", () => expect(classifyWebsiteAttribution({ utm_source: "google", utm_medium: "cpc" }).acquisition_source).toBe("WEBSITE"));
});

describe("mapMetaFields", () => {
  it("maps standard Instant Form questions and strips Meta's p: phone prefix", () => {
    const r = mapMetaFields([{ name: "full_name", values: ["Anita Verma"] }, { name: "phone_number", values: ["p:+919876543210"] }, { name: "email", values: ["a@x.com"] }, { name: "city", values: ["Raipur"] }, { name: "which_course_are_you_interested_in?", values: ["B.Tech"] }]);
    expect(r).toMatchObject({ full_name: "Anita Verma", mobile: "+919876543210", email: "a@x.com", district: "Raipur", programme: "B.Tech" });
  });
  it("joins first and last name", () => expect(mapMetaFields([{ name: "first_name", values: ["Anita"] }, { name: "last_name", values: ["Verma"] }]).full_name).toBe("Anita Verma"));
  it("custom mappings win over built-in aliases", () => expect(mapMetaFields([{ name: "Board Marks", values: ["88%"] }], { "board marks": "qualification" }).qualification).toBe("88%"));
  it("ignores unmapped and empty answers; invalid phone becomes empty", () => { const r = mapMetaFields([{ name: "random_q", values: ["x"] }, { name: "phone", values: ["12"] }, { name: "email", values: [""] }]); expect(r.mobile).toBe(""); expect(r.email).toBeUndefined(); expect((r as any).random_q).toBeUndefined(); });
});

describe("webhook authenticity helpers", () => {
  const raw = JSON.stringify({ a: 1 }); const secret = "s3cret";
  const sig = "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex");
  it("accepts a correct HMAC", () => expect(verifyHmac(raw, sig, secret)).toBe(true));
  it("rejects a tampered body, wrong secret, missing header or missing secret", () => {
    expect(verifyHmac(raw + " ", sig, secret)).toBe(false); expect(verifyHmac(raw, sig, "other")).toBe(false);
    expect(verifyHmac(raw, null, secret)).toBe(false); expect(verifyHmac(raw, sig, undefined)).toBe(false); expect(verifyHmac(raw, "sha256=zz", secret)).toBe(false);
  });
  it("bearer token check is exact and fails closed", () => { expect(bearerOk("Bearer abc", "abc")).toBe(true); expect(bearerOk("Bearer abd", "abc")).toBe(false); expect(bearerOk("abc", "abc")).toBe(false); expect(bearerOk("Bearer abc", undefined)).toBe(false); expect(bearerOk(null, "abc")).toBe(false); });
  it("safeEqual handles different lengths", () => expect(safeEqual("a", "ab")).toBe(false));
});

describe("schemas", () => {
  const landing = { source: "website", submission_id: "sub-12345678", enquiry_type: "admission_enquiry", student_name: "Anita", mobile_number: "+919876543210", email: "", state: "Chhattisgarh", city_or_district: "Raipur", qualification: "12th", interested_program: "B.Tech", admission_year: "2027", preferred_language: "English", preferred_call_time: "Morning", previous_percentage: "80", consent: true, consent_text_version: "v2", utm_source: "instagram", page_url: "https://sruraipur.vercel.app", submission_timestamp: "2026-12-01T10:00:00Z" };
  it("accepts the exact payload the landing page sends", () => expect(websiteLeadSchema.safeParse(landing).success).toBe(true));
  it("rejects a payload without a submission id", () => expect(websiteLeadSchema.safeParse({ ...landing, submission_id: "x" }).success).toBe(false));
  it("manual lead requires consent-bearing boolean and a name", () => { expect(manualLeadSchema.safeParse({ full_name: "A", mobile: "9876543210", consent: true }).success).toBe(false); expect(manualLeadSchema.safeParse({ full_name: "Anita", mobile: "9876543210", consent: true }).success).toBe(true); });
  it("update schema rejects unknown stages and out-of-range durations", () => { expect(updateLeadSchema.safeParse({ stage: "WON" }).success).toBe(false); expect(updateLeadSchema.safeParse({ call_duration: -1 }).success).toBe(false); expect(updateLeadSchema.safeParse({ stage: "INTERESTED" }).success).toBe(true); });
});

describe("lead filters round-trip through the URL", () => {
  it("keeps filters, sort and page", () => {
    const f = filtersFromParams(new URLSearchParams("stage=INTERESTED&counsellor=unassigned&followUp=overdue&sort=full_name&dir=asc&page=2&size=50"));
    expect(f).toMatchObject({ stage: "INTERESTED", counsellor: "unassigned", followUp: "overdue", sort: "full_name", dir: "asc", page: 2, size: 50 });
    expect(paramsFromFilters(f).toString()).toContain("stage=INTERESTED");
  });
  it("clamps bad page sizes and negative pages", () => { const f = filtersFromParams(new URLSearchParams("size=9999&page=-3")); expect(f.size).toBe(25); expect(f.page).toBe(0); });
});

describe("date ranges use Indian Standard Time day boundaries", () => {
  it("'today' starts at IST midnight (18:30 UTC the previous day) and spans 24h", () => {
    const r = resolveRange("today"); expect(r.from.endsWith("18:30:00.000Z")).toBe(true);
    expect(new Date(r.to).getTime() - new Date(r.from).getTime()).toBe(86_400_000);
    expect(istYmd(new Date(new Date(r.from).getTime() + 3600_000))).toBe(istYmd());
  });
  it("custom range includes the whole end day", () => { const r = resolveRange("custom", { from: "2027-01-01", to: "2027-01-03" }); expect(new Date(r.to).getTime() - new Date(r.from).getTime()).toBe(3 * 86_400_000); });
});
