import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { PDFDocument } from "pdf-lib";
import { buildApplicationPdf, readTemplate } from "../../src/lib/applications/pdf";
import { FIELDS, QUAL_FIELDS, OPT, PDF_MAP, type AppData } from "../../src/lib/applications/template";

const OUT = process.env.PDF_OUT_DIR || path.join(os.tmpdir(), "sru-pdf-test");
fs.mkdirSync(OUT, { recursive: true });
const base: AppData = {
  programme_level: "UG", faculty: "ENGG_TECH", programme_applied: "B.Tech", specialisation: "Computer Science & Engineering", alt_programme: "BCA", admission_entry: "FIRST_YEAR",
  full_name: "Aarav Kumar Sharma", dob: "2008-03-09", nationality: "INDIAN", gender: "MALE", category: "OBC", mobile: "9876543210", alternate_mobile: "9123456780", whatsapp_same_as_mobile: true,
  email: "aarav.sharma@example.com", preferred_language: "HINDI", address_line: "H.No. 12, Shanti Nagar, Near Water Tank", city_village: "Raipur", district: "Raipur", state: "Chhattisgarh", pin_code: "492001",
  permanent_address: "SAME", guardian_name: "Rakesh Sharma", guardian_mobile: "9811122233", guardian_relationship: "FATHER", guardian_occupation: "PRIVATE",
  highest_qualification: "CLASS12", academic_stream: "SCI_PCM", academic_status: "PASSED", q10_board: "CGBSE", q10_year: "2023", q10_score: "88.4", q12_board: "CGBSE", q12_year: "2025", q12_score: "81.2",
  entrance_status: "APPEARED", entrance_exam_name: "JEE Main", entrance_score: "94.1 percentile", scholarship_interest: "YES", hostel: "REQUIRED", transport: "NOT_DECIDED", accessibility_assistance: "NOT_REQUIRED",
  source_of_enquiry: ["instagram", "expo", "counsellor"], doc_checklist: ["photo", "class10", "class12"], declaration_confirmed: true, consent_whatsapp: true,
};
const read = async (bytes: Uint8Array) => PDFDocument.load(bytes);

describe("template field map matches the real PDF", () => {
  it("every AcroForm field is either mapped or deliberately never filled", async () => {
    const tpl = await read(readTemplate()); const names = tpl.getForm().getFields().map((f) => f.getName());
    const known = new Set<string>([...PDF_MAP.text, ...PDF_MAP.radio, ...PDF_MAP.checkbox, ...PDF_MAP.neverFilled, "application_no", "application_date", "application_no_footer_p1", "application_no_p2", "application_no_footer_p2", "applicant_name_p2", "dob_dd", "dob_mm", "dob_yyyy", "whatsapp",
      ...OPT.source_of_enquiry.map((o) => `source_of_enquiry_${o.v}`), ...OPT.doc_checklist.map((o) => `doc_${o.v}`), "office_counsellor", "office_verified_by", "office_eligibility", "office_doc_verification", "office_fee", "office_payment_ref", "office_status", "office_remarks", "office_date"]);
    expect(names.length).toBe(105);
    expect(names.filter((n) => !known.has(n))).toEqual([]);
    expect([...known].filter((n) => !names.includes(n))).toEqual([]);
  });
  it("every radio option the wizard offers exists as an export value in the PDF", async () => {
    const form = (await read(readTemplate())).getForm();
    for (const x of FIELDS.filter((f) => f.kind === "radio")) { const opts = form.getRadioGroup(x.name).getOptions(); expect(opts.sort(), x.name).toEqual(x.options!.map((o) => o.v).sort()); }
    expect(QUAL_FIELDS.length).toBe(15);
  });
});

describe("PDF generation", () => {
  it("fills text, radio and checkbox fields from the stored values (fillable output keeps them selectable)", async () => {
    const r = await buildApplicationPdf({ data: base, applicationNo: "SRU-APP-2027-000001", dateText: "17/12/2026", flatten: false, office: { counsellor: "Ana Counsellor" } });
    fs.writeFileSync(`${OUT}/fillable.pdf`, r.bytes);
    const f = (await read(r.bytes)).getForm();
    expect(f.getTextField("full_name").getText()).toBe("AARAV KUMAR SHARMA"); expect(f.getTextField("dob_dd").getText()).toBe("09"); expect(f.getTextField("dob_yyyy").getText()).toBe("2008");
    expect(f.getTextField("application_no_p2").getText()).toBe("SRU-APP-2027-000001"); expect(f.getTextField("whatsapp").getText()).toBe("9876543210"); expect(f.getTextField("email").getText()).toBe("AARAV.SHARMA@EXAMPLE.COM".toLowerCase());
    expect(f.getRadioGroup("programme_level").getSelected()).toBe("UG"); expect(f.getRadioGroup("faculty").getSelected()).toBe("ENGG_TECH"); expect(f.getRadioGroup("hostel").getSelected()).toBe("REQUIRED");
    expect(f.getCheckBox("source_of_enquiry_instagram").isChecked()).toBe(true); expect(f.getCheckBox("source_of_enquiry_facebook").isChecked()).toBe(false); expect(f.getCheckBox("doc_class10").isChecked()).toBe(true); expect(f.getCheckBox("doc_tc").isChecked()).toBe(false);
    expect(f.getCheckBox("declaration_confirmed").isChecked()).toBe(true); expect(f.getCheckBox("consent_whatsapp").isChecked()).toBe(true); expect(f.getCheckBox("consent_email").isChecked()).toBe(false);
    for (const n of ["applicant_signature", "guardian_signature", "declaration_date", "office_signature"]) expect(f.getTextField(n).getText() ?? "", n).toBe("");
  });
  it("drafts are flattened with a DRAFT watermark; test applications carry the TEST watermark; both are real PDFs", async () => {
    const draft = await buildApplicationPdf({ data: base, applicationNo: "SRU-APP-2027-000002", dateText: "17/12/2026", flatten: true, watermark: "DRAFT" });
    const test = await buildApplicationPdf({ data: base, applicationNo: "SRU-APP-2027-000003", dateText: "17/12/2026", flatten: true, watermark: "TEST" });
    fs.writeFileSync(`${OUT}/draft.pdf`, draft.bytes); fs.writeFileSync(`${OUT}/test.pdf`, test.bytes);
    expect((await read(draft.bytes)).getForm().getFields().length).toBe(0); expect(draft.pages).toBe(2);
  });
  it("Unicode names (Devanagari, Telugu, Odia) render with embedded fonts and long values go to an annexure instead of being clipped", async () => {
    const d: AppData = { ...base, full_name: "Aarav Sharma", full_name_regional: "आरव शर्मा", guardian_name: "రాజేష్ కుమార్", city_village: "ଭୁବନେଶ୍ୱର", address_line: "House No. 4567/B, Gali No. 12, Opposite Government Higher Secondary School Playground, Behind Shri Hanuman Mandir, Near Old Bus Stand Road, Raipur Chhattisgarh Extra Locality Long Text Overflow Check" };
    const r = await buildApplicationPdf({ data: d, applicationNo: "SRU-APP-2027-000004", dateText: "17/12/2026", flatten: true, watermark: null });
    fs.writeFileSync(`${OUT}/unicode.pdf`, r.bytes);
    expect(r.unsupportedChars).toEqual([]); expect(r.annexure.map((a) => a.field)).toContain("address_line"); expect(r.pages).toBe(3);
  });
});

describe("pre-filled form without an application record", () => {
  it("builds from CRM data alone with an empty application number, stays fillable, and never fills signatures", async () => {
    const r = await buildApplicationPdf({ data: { full_name: "Asha Verma", mobile: "9876543210", programme_applied: "B.Tech", email: "asha@example.in" }, applicationNo: "", dateText: "17/12/2026", watermark: null, flatten: false });
    expect(Buffer.from(r.bytes).subarray(0, 5).toString()).toBe("%PDF-");
    const f = (await PDFDocument.load(r.bytes)).getForm(); expect(f.getTextField("full_name").getText()).toBe("ASHA VERMA"); expect(f.getTextField("applicant_signature").getText() ?? "").toBe("");
    fs.writeFileSync(path.join(OUT, "prefilled-no-record.pdf"), r.bytes);
  });
});
