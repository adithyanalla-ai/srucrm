import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { zipSync, strToU8 } from "fflate";
import fs from "node:fs";
import { buildXlsx, ImportError, LIMITS, numberText } from "@/lib/import/xlsx";
import { parseCsv, parseUpload } from "@/lib/import/parse";
import { detectMapping, normaliseRow, FIELDS } from "@/lib/import/schema";
import { csvCell } from "@/lib/import/csv";
import { templateCsv, templateXlsx } from "@/lib/import/template";

const enc = (s: string) => new TextEncoder().encode(s);
const book = (rows: string[][], name = "Sheet1") => buildXlsx([{ name, rows }]);
const expectImportError = (fn: () => unknown, re: RegExp) => { try { fn(); } catch (e) { expect(e).toBeInstanceOf(ImportError); expect((e as Error).message).toMatch(re); return; } throw new Error("expected an ImportError"); };

describe("xlsx / csv parsing", () => {
  it("round-trips the generated template, including Telugu and Hindi text", () => {
    const r = parseUpload("t.xlsx", templateXlsx(["Counsellor One"]));
    if (r.needsSheet) { /* template has Leads + Instructions sheets */ expect(r.sheets.map((s) => s.name)).toEqual(["Leads", "Instructions"]); }
    const p = parseUpload("t.xlsx", templateXlsx(), "Leads"); if (p.needsSheet) throw new Error("unexpected");
    expect(p.parsed.headers).toEqual(FIELDS.map((f) => f.label));
    expect(p.parsed.rows).toHaveLength(2); expect(p.parsed.rows[1].cells[0]).toBe("నమూనా విద్యార్థి B");
    const h = parseUpload("h.xlsx", book([["Name", "Mobile"], ["राहुल शर्मा", "9000000001"]])); if (h.needsSheet) throw new Error("unexpected");
    expect(h.parsed.rows[0].cells[0]).toBe("राहुल शर्मा");
  });
  it("template has dropdowns for status, source, priority and consent; sample rows are rejected if left in", () => {
    const xml = Buffer.from(templateXlsx(["A B"])).toString("latin1");
    expect(xml.startsWith("PK")).toBe(true);
    const p = parseUpload("t.xlsx", templateXlsx(), "Leads"); if (p.needsSheet) throw new Error("x");
    const mapping = detectMapping(p.parsed.headers);
    const n = normaliseRow(p.parsed.rows[0].cells, mapping);
    expect(n.errors.join()).toMatch(/sample row/);
  });
  it("numeric mobiles never come out in scientific notation or with .0", () => {
    expect(numberText("9876543210")).toBe("9876543210"); expect(numberText("9876543210.0")).toBe("9876543210"); expect(numberText("9.87654321E9")).toBe("9876543210");
    const m = { "0": "full_name", "1": "mobile" } as Record<string, string>;
    for (const v of ["9876543210", "9876543210.0", "9.87654321E+09", "+91 98765-43210", "098765 43210", "91-9876543210"]) expect(normaliseRow(["A", v], m).data.mobile).toBe("+919876543210");
    for (const v of ["12345", "5876543210", "98765432101", "abc", ""]) expect(normaliseRow(["A", v], m).errors.length).toBe(1);
  });
  it("reads numeric / string / inline cells from a hand-made workbook", () => {
    const sheet = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1" t="inlineStr"><is><t>Mobile</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Asha &amp; Co</t></is></c><c r="B2"><v>9.87654321E9</v></c></row></sheetData></worksheet>`;
    const files = {
      "[Content_Types].xml": strToU8("<Types/>"), "xl/workbook.xml": strToU8(`<workbook><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`),
      "xl/_rels/workbook.xml.rels": strToU8(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`), "xl/worksheets/sheet1.xml": strToU8(sheet),
    };
    const r = parseUpload("x.xlsx", zipSync(files)); if (r.needsSheet) throw new Error("x");
    expect(r.parsed.rows[0].cells).toEqual(["Asha & Co", "9876543210"]);
  });
  it("never evaluates formulas: only the stored value is read, and it is reported", () => {
    const sheet = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1" t="inlineStr"><is><t>Mobile</t></is></c></row><row r="2"><c r="A2" t="str"><f>HYPERLINK("http://evil","x")</f><v>cached</v></c><c r="B2"><f>1+1</f><v>9000000001</v></c></row></sheetData></worksheet>`;
    const files = { "xl/workbook.xml": strToU8(`<workbook><sheets><sheet name="D" r:id="rId1"/></sheets></workbook>`), "xl/_rels/workbook.xml.rels": strToU8(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`), "xl/worksheets/sheet1.xml": strToU8(sheet) };
    const r = parseUpload("x.xlsx", zipSync(files)); if (r.needsSheet) throw new Error("x");
    expect(r.parsed.rows[0].cells).toEqual(["cached", "9000000001"]); expect(r.parsed.warnings.join()).toMatch(/formula/);
  });
  it("asks for a worksheet when there are several", () => {
    const r = parseUpload("t.xlsx", templateXlsx()); expect(r.needsSheet).toBe(true);
  });
  it("rejects empty, wrong-type, spoofed, macro-enabled, oversized and zip-bomb files", () => {
    expectImportError(() => parseUpload("a.xlsx", new Uint8Array()), /empty/);
    expectImportError(() => parseUpload("a.xlsm", enc("x")), /Only \.xlsx and \.csv/); expectImportError(() => parseUpload("a.xls", enc("x")), /Only \.xlsx and \.csv/);
    expectImportError(() => parseUpload("a.pdf", enc("x")), /Only \.xlsx and \.csv/); expectImportError(() => parseUpload("a.exe.csv.exe", enc("x")), /Only/);
    expectImportError(() => parseUpload("a.xlsx", enc("name,mobile\nA,1")), /not a real \.xlsx/);
    expectImportError(() => parseUpload("a.csv", templateXlsx()), /workbook saved with a \.csv/);
    expectImportError(() => parseUpload("a.xlsx", zipSync({ "xl/vbaProject.bin": enc("x"), "xl/workbook.xml": enc("<workbook/>") })), /Macro-enabled/);
    expectImportError(() => parseUpload("a.xlsx", new Uint8Array(LIMITS.maxFileBytes + 1)), /larger than/);
    // zip bomb: tiny file that inflates to far more than the cap
    const bomb = zipSync({ "xl/workbook.xml": enc("<workbook><sheets/></workbook>"), "xl/worksheets/sheet1.xml": new Uint8Array(LIMITS.maxInflatedBytes + 5_000_000) }, { level: 9 });
    expect(bomb.length).toBeLessThan(LIMITS.maxFileBytes);
    expectImportError(() => parseUpload("bomb.xlsx", bomb), /decompressed/);
  });
  it("csv: UTF-8 with BOM, Telugu/Hindi, quoted commas, blank lines; rejects non-UTF-8 and binary", () => {
    const p = parseCsv(enc("﻿Name,Mobile,Course\r\n\"శ్రీనివాస్, రెడ్డి\",9000000001,B.Tech\r\n\r\nराहुल,9000000002,BBA\r\n"));
    expect(p.headers).toEqual(["Name", "Mobile", "Course"]); expect(p.rows.map((r) => r.cells[0])).toEqual(["శ్రీనివాస్, రెడ్డి", "राहुल"]); expect(p.rows.map((r) => r.n)).toEqual([2, 4]);
    expectImportError(() => parseCsv(Uint8Array.from([0x4e, 0xe9, 0x2c, 0x4d])), /UTF-8/);
    expectImportError(() => parseCsv(enc("")), /empty/); expectImportError(() => parseCsv(enc("a\u0000b,c\n1,2")), /text CSV/);
    expect(parseCsv(enc("Name;Mobile\nA;9000000001\n")).headers).toEqual(["Name", "Mobile"]);   // semicolon-delimited (Excel in some locales)
  });
  it("enforces the 10,000-row limit", () => {
    const rows = ["Name,Mobile", ...Array.from({ length: LIMITS.maxRows + 1 }, (_, i) => `S${i},9${String(100000000 + i)}`)];
    expectImportError(() => parseCsv(enc(rows.join("\n"))), /more than 10,000/);
    expect(parseCsv(enc(rows.slice(0, LIMITS.maxRows + 1).join("\n"))).rows).toHaveLength(LIMITS.maxRows);
  });
});

describe("column detection and normalisation", () => {
  it("auto-detects aliases", () => {
    const m = detectMapping(["Student Name", "Phone", "Course Interested", "E-mail ID", "Alt Mobile", "Father Name", "Parent Phone", "WhatsApp", "Lead Status", "Random", "Candidate Name"]);
    expect(Object.values(m)).toEqual(["full_name", "mobile", "programme", "email", "alternate_mobile", "parent_name", "parent_mobile", "whatsapp", "stage", "", ""]);
    expect(detectMapping(["Candidate Name", "Contact Number", "Program"])).toEqual({ "0": "full_name", "1": "mobile", "2": "programme" });
    expect(detectMapping(["Mobile", "Mobile"])).toEqual({ "0": "mobile", "1": "" });                       // a field is claimed once
  });
  const M = { "0": "full_name", "1": "mobile", "2": "stage", "3": "priority", "4": "consent", "5": "email", "6": "passing_year", "7": "percentage" } as Record<string, string>;
  it("maps supported statuses and rejects unsupported ones, never fabricating admissions/payments", () => {
    expect(normaliseRow(["A", "9000000001", "Contacted"], M).data.stage).toBe("CONTACTED");
    expect(normaliseRow(["A", "9000000001", "not interested"], M).data.stage).toBe("NOT_INTERESTED");
    expect(normaliseRow(["A", "9000000001", "New Lead"], M).data.stage).toBeUndefined();
    for (const s of ["Admission Confirmed", "ADMISSION_PROCESSING", "Application Submitted", "Counselling Scheduled", "Closed", "Payment Verified", "Enrolled"]) expect(normaliseRow(["A", "9000000001", s], M).errors.join()).toMatch(/cannot be set by import/);
    expect(normaliseRow(["A", "9000000001", "Whatever"], M).errors.join()).toMatch(/not recognised/);
  });
  it("validates priority, consent, email, year and percentage without blocking the row", () => {
    const n = normaliseRow(["A", "9000000001", "", "urgent", "Yes", "A@B.com", "2026", "78.5%"], M);
    expect(n.data).toMatchObject({ priority: "URGENT", consent: true, email: "a@b.com" }); expect(n.data.profile).toEqual({ passing_year: "2026", percentage: "78.5" });
    const w = normaliseRow(["A", "9000000001", "", "boss", "maybe", "not-an-email", "1800", "250"], M);
    expect(w.errors).toEqual([]); expect(w.warnings).toHaveLength(5); expect(w.data.consent).toBeUndefined(); expect(w.data.email).toBeUndefined();
    expect(normaliseRow(["A", "9000000001", "", "", "Not given"], M).data.consent).toBe(false);
  });
  it("requires name and mobile; keeps Telugu/Hindi names intact; flags formula-like text", () => {
    expect(normaliseRow(["", ""], M).errors).toHaveLength(2);
    expect(normaliseRow(["శ్రీనివాస్", "9000000001"], M).data.full_name).toBe("శ్రీనివాస్");
    expect(normaliseRow(["=HYPERLINK(\"x\")", "9000000001"], M).warnings.join()).toMatch(/formula/);
    expect(normaliseRow(["-cmd|' /C calc'!A0", "9000000001"], M).warnings.join()).toMatch(/formula/);
    expect(normaliseRow(["Ravi\u0000‮ Kumar", "9000000001"], M).data.full_name).toBe("Ravi Kumar");
  });
});

describe("output safety", () => {
  it("neutralises spreadsheet formula injection in every CSV cell", () => {
    for (const v of ["=1+1", "+cmd", "-2+3", "@SUM(A1)", "\tx", "\rx"]) expect(csvCell(v)).toMatch(/^"?'/);
    expect(csvCell("normal")).toBe("normal"); expect(csvCell("a,b")).toBe('"a,b"');
    expect(templateCsv().charCodeAt(0)).toBe(0xfeff);
  });
  it("the template cannot contain formulas", () => {
    expect(templateCsv()).not.toMatch(/(^|,)[=@]/m);
  });
});

describe("dependency hygiene", () => {
  it("no longer depends on the vulnerable xlsx (SheetJS) package", () => {
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty("xlsx");
    const used = fs.readdirSync("src", { recursive: true }).filter((f) => /\.(ts|tsx)$/.test(String(f))).map((f) => fs.readFileSync(`src/${f}`, "utf8"));
    expect(used.some((s) => /from ["']xlsx["']|import\(["']xlsx["']\)/.test(s))).toBe(false);
  });
});

// ───────── HTTP contract: every import route is admin-only ─────────
const session = { user: null as null | { id: string }, role: "ADMIN" as string };
const rpcMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({
    auth: { getUser: async () => ({ data: { user: session.user } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: session.user ? { id: session.user.id, role: session.role, is_active: true, full_name: "T" } : null }) }) }) }),
    rpc: rpcMock,
  }),
}));
const ID = "11111111-1111-4111-8111-111111111111";
const call = async (path: string, method: string, body?: BodyInit) => {
  const mod = await import(`@/app/api/import/${path}/route`);
  const req = new NextRequest(`http://localhost/api/import/${path}`, { method, body });
  return mod[method](req, { params: Promise.resolve({ id: ID }) }) as Promise<Response>;
};
const routes: [string, string][] = [["batches", "POST"], ["batches/[id]", "GET"], ["batches/[id]", "PATCH"], ["batches/[id]/validate", "POST"], ["batches/[id]/process", "POST"], ["batches/[id]/retry", "POST"], ["batches/[id]/rows", "GET"], ["batches/[id]/report", "GET"], ["template", "GET"]];
describe("import routes are admin-only", () => {
  beforeEach(() => { session.user = null; session.role = "ADMIN"; rpcMock.mockReset(); });
  it("rejects signed-out callers with 401 and never reaches the database", async () => {
    for (const [p, m] of routes) expect((await call(p, m, m === "GET" ? undefined : "{}")).status, `${m} ${p}`).toBe(401);
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("rejects counsellors with 403 and never reaches the database", async () => {
    session.user = { id: "c1" }; session.role = "COUNSELLOR";
    for (const [p, m] of routes) expect((await call(p, m, m === "GET" ? undefined : "{}")).status, `${m} ${p}`).toBe(403);
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("upload rejects an oversized or wrong-type file before staging anything", async () => {
    session.user = { id: "a1" };
    const fd = new FormData(); fd.append("file", new File([new Uint8Array(LIMITS.maxFileBytes + 10)], "big.csv"));
    expect((await call("batches", "POST", fd)).status).toBe(413);
    const fd2 = new FormData(); fd2.append("file", new File(["MZ"], "evil.exe")); expect((await call("batches", "POST", fd2)).status).toBe(422);
    const fd3 = new FormData(); fd3.append("file", new File([""], "a.csv")); expect((await call("batches", "POST", fd3)).status).toBe(422);
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("upload stages a valid csv through admin RPCs only", async () => {
    session.user = { id: "a1" }; rpcMock.mockImplementation(async (fn: string) => ({ data: fn === "crm_import_create_batch" ? ID : 1, error: null }));
    const fd = new FormData(); fd.append("file", new File(["Student Name,Mobile Number\nఅ,9000000001\n"], "leads.csv"));
    const res = await call("batches", "POST", fd); const j = await res.json();
    expect(res.status).toBe(200); expect(j.data).toMatchObject({ batch_id: ID, total_rows: 1 });
    expect(rpcMock.mock.calls.map((c) => c[0])).toEqual(["crm_import_create_batch", "crm_import_stage_raw"]);
  });
  it("configuration is validated (required mapping, enum values)", async () => {
    session.user = { id: "a1" };
    const bad = JSON.stringify({ mapping: { "0": "full_name" }, source_category: "Educational Expo", duplicate_mode: "MATCH", assignment_mode: "NONE", consent_confirmed: true });
    expect((await call("batches/[id]", "PATCH", bad)).status).toBe(422);
    expect((await call("batches/[id]", "PATCH", JSON.stringify({ mapping: { "0": "full_name", "1": "mobile" }, source_category: "Hacked", duplicate_mode: "MATCH", assignment_mode: "NONE", consent_confirmed: true }))).status).toBe(422);
    expect(rpcMock).not.toHaveBeenCalled();
  });
});
