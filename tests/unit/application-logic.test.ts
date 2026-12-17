import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { ALLOWED_KEYS, completionPercent, validateApplication, STEPS } from "@/lib/applications/template";
import { prefillFromLead, mapQualification } from "@/lib/applications/prefill";
import { sniffMime, validateUpload } from "@/lib/applications/server";

const lead = { full_name: "Asha Verma", mobile: "+91 98765 43210", alternate_mobile: "9123456789", email: "a@x.in", state: "Chhattisgarh", district: "Raipur", programme: "B.Tech", qualification: "12th", stream: "Science", preferred_language: "Hindi" };
describe("prefill", () => {
  it("fills identity from the lead and never declarations, consents or signatures", () => {
    const d = prefillFromLead(lead) as Record<string, unknown>;
    expect(d.full_name).toBe("Asha Verma"); expect(d.mobile).toBe("9876543210"); expect(d.email).toBe("a@x.in");
    for (const k of ["declaration_confirmed", "consent_whatsapp", "consent_phone", "consent_email", "applicant_signature", "guardian_signature", "declaration_date"]) expect(d[k], k).toBeUndefined();
  });
  it("only emits allow-listed keys and maps qualification", () => {
    for (const k of Object.keys(prefillFromLead(lead))) expect(ALLOWED_KEYS.has(k), k).toBe(true);
    expect(mapQualification("12th")).toBeTruthy();
  });
});
describe("validation", () => {
  it("empty form has problems on every step and 0 completion; declaration is mandatory", () => {
    const p = validateApplication({}); expect(Object.keys(p).length).toBeGreaterThan(5); expect(p.declaration_confirmed).toBeTruthy();
    expect(completionPercent({})).toBe(0); expect(STEPS.length).toBe(6);
  });
  it("conditional fields are required only when their trigger is chosen", () => {
    const a = validateApplication({ nationality: "INDIAN" }), b = validateApplication({ nationality: "OTHER" });
    expect(a.nationality_other).toBeUndefined(); expect(b.nationality_other).toBeTruthy();
  });
});
describe("uploads", () => {
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  it("detects type from content, not the declared name", () => { expect(sniffMime(pdf)).toBe("application/pdf"); expect(sniffMime(png)).toBe("image/png"); expect(sniffMime(new Uint8Array([1, 2, 3, 4, 5]))).toBeNull(); });
  it("accepts matching PDFs, rejects empty, mismatched, unsupported and oversized files", () => {
    expect(validateUpload(pdf, "application/pdf")).toBe("application/pdf");
    expect(() => validateUpload(new Uint8Array(), "application/pdf")).toThrow(); expect(() => validateUpload(pdf, "image/png")).toThrow();
    expect(() => validateUpload(new TextEncoder().encode("MZ<script>"), "application/pdf")).toThrow();
    const big = new Uint8Array(4 * 1024 * 1024 + 1); big.set(pdf); expect(() => validateUpload(big, "application/pdf")).toThrow(/4 MB/);
  });
});
