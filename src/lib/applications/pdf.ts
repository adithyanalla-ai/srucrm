import fs from "node:fs";
import path from "node:path";
import { PDFArray, PDFDocument, PDFFont, PDFName, PDFRef, PDFTextField, PDFCheckBox, PDFRadioGroup, StandardFonts, degrees, rgb } from "pdf-lib";
import { EventEmitter } from "node:events";
import * as fontkitModule from "fontkit";
import { OPT, QUAL_FIELDS, TEMPLATE_PATH, TEMPLATE_VERSION, type AppData } from "./template";

/**
 * Fills the ORIGINAL university template (public/documents/admission-application-2027-28.pdf) with CRM data. The blank template on disk is never
 * modified. Everything is drawn with embedded Noto Sans fonts (Latin, Latin-extended, Devanagari, Telugu, Odia) so student names in Indian scripts render
 * correctly, and no value is ever clipped: text is shrunk to fit and, if it still cannot fit, the printed field shows the start of the value followed by
 * "(continued — see Annexure)" and the full value is listed on an added Annexure page.
 */
// fontkit 2 (correct Indic shaping: Devanagari, Telugu, Odia) with the small adapter pdf-lib's font-subset embedder expects (`encodeStream`).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const baseFontkit: any = (fontkitModule as any).default ?? fontkitModule;
const fontkit = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  create: (bytes: Uint8Array, postscriptName?: string): any => {
    const font = baseFontkit.create(bytes, postscriptName); const createSubset = font.createSubset.bind(font);
    font.createSubset = () => {
      const s = createSubset();
      s.encodeStream = () => { const em = new EventEmitter(); queueMicrotask(() => { try { em.emit("data", Buffer.from(s.encode())); em.emit("end"); } catch (e) { em.emit("error", e); } }); return em; };
      return s;
    };
    return font;
  },
};
const root = process.cwd();
const asset = (n: string) => fs.readFileSync(path.join(root, "src/lib/applications/assets", n));
export const readTemplate = () => fs.readFileSync(path.join(root, "public", TEMPLATE_PATH));

export interface OfficeData { counsellor?: string; eligibility?: string; documents?: string; fee?: string; status?: string; verifiedBy?: string; paymentRef?: string; remarks?: string; reviewedOn?: string }
export interface BuildInput {
  data: AppData; applicationNo: string; dateText: string; office?: OfficeData; watermark?: "DRAFT" | "TEST" | null;
  /** Flatten = what is printed is final (drafts and submitted snapshots). Offline pre-filled forms stay fillable. */
  flatten: boolean; photo?: { bytes: Uint8Array; mime: string } | null; uploadedDocKinds?: string[];
}
export interface BuildResult { bytes: Uint8Array; annexure: { field: string; label: string; value: string }[]; unsupportedChars: string[]; pages: number }

const FONT_FILES = { latin: "noto-latin.woff", latinExt: "noto-latin-ext.woff", devanagari: "noto-devanagari.woff", telugu: "noto-telugu.woff", oriya: "noto-oriya.woff", bold: "noto-latin-600.woff" };
type FontKey = keyof typeof FONT_FILES;

const LABELS: Record<string, string> = { programme_applied: "Programme applied for", specialisation: "Specialisation / branch", alt_programme: "Alternative programme", full_name: "Full name", full_name_regional: "Name in regional script", email: "Email address", address_line: "House No. / Street / Locality", city_village: "City / Village", district: "District", state: "State", permanent_address_other: "Permanent address", permanent_address_line2: "Permanent address (continued)", guardian_name: "Parent / guardian name", accessibility_details: "Accessibility details", entrance_exam_name: "Examination name", entrance_score: "Score / rank", faculty_other: "Other faculty" };
const upperLatin = (s: string) => s.replace(/[a-z]/g, (c) => c.toUpperCase());                   // the form asks for CAPITAL LETTERS; Indian-script text is untouched
const KEEP_CASE = new Set(["email"]);

const rangeOf = (cp: number): FontKey => (cp >= 0x0900 && cp <= 0x097f) || (cp >= 0xa8e0 && cp <= 0xa8ff) ? "devanagari" : cp >= 0x0c00 && cp <= 0x0c7f ? "telugu" : cp >= 0x0b00 && cp <= 0x0b7f ? "oriya" : "latin";

export async function buildApplicationPdf(inp: BuildInput): Promise<BuildResult> {
  const pdf = await PDFDocument.load(readTemplate());
  pdf.registerFontkit(fontkit);
  const embedded = new Map<FontKey, PDFFont>();
  const cover = new Map<FontKey, (cp: number) => boolean>();
  const getFont = async (k: FontKey) => {
    if (!embedded.has(k)) {
      const bytes = asset(FONT_FILES[k]); const font = await pdf.embedFont(bytes, { subset: true });
      embedded.set(k, font); const fk = baseFontkit.create(bytes) as { hasGlyphForCodePoint: (c: number) => boolean }; cover.set(k, (cp) => fk.hasGlyphForCodePoint(cp));
    }
    return embedded.get(k)!;
  };
  const unsupported = new Set<string>();
  /** Pick one embedded font able to draw the whole string; characters no bundled font has are replaced by "?" and reported. */
  const prepare = async (text: string): Promise<{ font: PDFFont; text: string }> => {
    const cps = [...text].map((c) => c.codePointAt(0)!);
    const script = cps.map(rangeOf).find((k) => k !== "latin") ?? "latin";
    const order: FontKey[] = script === "latin" ? ["latin", "latinExt"] : [script, "latin", "latinExt"];
    for (const k of order) await getFont(k);
    const out: string[] = []; let chosen: FontKey = order[0];
    // a single font is used per field: the script font also carries basic Latin; everything else falls back to "?"
    const fonts = order.filter((k) => cps.every((cp) => cp < 0x20 || cover.get(k)!(cp)));
    if (fonts.length) chosen = fonts[0];
    for (const cp of cps) { const ch = String.fromCodePoint(cp); if (cp < 0x20 || cover.get(chosen)!(cp)) out.push(ch); else { unsupported.add(ch); out.push("?"); } }
    return { font: embedded.get(chosen)!, text: out.join("") };
  };
  const bold = await getFont("bold");
  const form = pdf.getForm();
  const annexure: BuildResult["annexure"] = [];

  const setText = async (name: string, raw: unknown) => {
    if (raw === undefined || raw === null) return; const s0 = String(raw).replace(/\s+/g, " ").trim(); if (!s0) return;
    const field = form.getTextField(name); const w = field.acroField.getWidgets()[0]; const rect = w.getRectangle();
    const s = KEEP_CASE.has(name) ? s0 : upperLatin(s0);
    const { font, text } = await prepare(s);
    const maxW = rect.width - 6; let size = Math.min(10, Math.max(6, rect.height - 5));
    const fits = (t: string, sz: number) => font.widthOfTextAtSize(t, sz) <= maxW;
    let shown = text;
    const comb = field.isCombed?.() ?? false;
    if (comb) { size = Math.min(size, 9); }
    else {
      while (size > 6 && !fits(shown, size)) size -= 0.5;
      if (!fits(shown, size)) {                                                                  // still too long at 6 pt: keep the start, point to the annexure
        const note = " (cont. — see Annexure)"; let cut = shown.length;
        while (cut > 1 && !fits([...shown].slice(0, cut).join("") + note, size)) cut--;
        annexure.push({ field: name, label: LABELS[name] ?? name, value: s });
        shown = [...shown].slice(0, cut).join("") + note;
      }
    }
    field.setText(shown); field.setFontSize(size); field.updateAppearances(font);
  };
  const setRadio = (name: string, v: unknown) => { if (typeof v !== "string" || !v) return; const g = form.getRadioGroup(name); if (g.getOptions().includes(v)) g.select(v); };
  const setCheck = (name: string, on: unknown) => { const c = form.getCheckBox(name); if (on === true) c.check(); else c.uncheck(); };

  const d = inp.data;
  // header + footers
  for (const n of ["application_no", "application_no_footer_p1", "application_no_p2", "application_no_footer_p2"]) await setText(n, inp.applicationNo);
  await setText("application_date", inp.dateText);
  await setText("applicant_name_p2", d.full_name);
  // text fields (1:1 names)
  for (const n of ["programme_applied", "specialisation", "alt_programme", "faculty_other", "full_name", "full_name_regional", "nationality_other", "mobile", "alternate_mobile", "email", "preferred_language_other", "address_line", "city_village", "district", "state", "pin_code", "permanent_address_other", "permanent_address_line2", "guardian_name", "guardian_mobile", ...QUAL_FIELDS.map((q) => q.name), "entrance_exam_name", "entrance_score", "accessibility_details"])
    await setText(n, d[n]);
  await setText("whatsapp", d.whatsapp_same_as_mobile === true ? d.mobile : d.whatsapp);
  // date of birth → three boxes
  const dob = String(d.dob ?? ""); const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob);
  if (m) { await setText("dob_dd", m[3]); await setText("dob_mm", m[2]); await setText("dob_yyyy", m[1]); }
  // radios & checkboxes
  for (const n of ["programme_level", "faculty", "admission_entry", "nationality", "gender", "category", "preferred_language", "permanent_address", "guardian_relationship", "guardian_occupation", "highest_qualification", "academic_stream", "academic_status", "entrance_status", "scholarship_interest", "hostel", "transport", "accessibility_assistance"]) setRadio(n, d[n]);
  setCheck("whatsapp_same_as_mobile", d.whatsapp_same_as_mobile);
  const src = Array.isArray(d.source_of_enquiry) ? d.source_of_enquiry : [];
  for (const o of OPT.source_of_enquiry) setCheck(`source_of_enquiry_${o.v}`, src.includes(o.v));
  const docs = new Set<string>([...(Array.isArray(d.doc_checklist) ? d.doc_checklist : []), ...(inp.uploadedDocKinds ?? []).map((k) => ({ PHOTO: "photo", CLASS10: "class10", CLASS12: "class12", DIPLOMA_DEGREE: "diploma_degree", TC: "tc", MIGRATION: "migration", ID_PROOF: "id", CATEGORY_CERT: "category", ENTRANCE_SCORECARD: "entrance", OTHER: "other" } as Record<string, string>)[k]).filter(Boolean)]);
  for (const o of OPT.doc_checklist) setCheck(`doc_${o.v}`, docs.has(o.v));
  for (const n of ["declaration_confirmed", "consent_whatsapp", "consent_phone", "consent_email"]) setCheck(n, d[n]);

  // Section 10 — office use. Only what the CRM actually records; signatures are never filled.
  const of = inp.office;
  if (of) {
    await setText("office_counsellor", of.counsellor); await setText("office_verified_by", of.verifiedBy); await setText("office_payment_ref", of.paymentRef);
    await setText("office_remarks", of.remarks); await setText("office_date", of.reviewedOn);
    setRadio("office_eligibility", of.eligibility); setRadio("office_doc_verification", of.documents); setRadio("office_fee", of.fee); setRadio("office_status", of.status);
  }

  const pages = pdf.getPages();
  // photograph: drawn into the template's own 35 × 45 mm box when the student uploaded one
  if (inp.photo) {
    try {
      const img = inp.photo.mime === "image/png" ? await pdf.embedPng(inp.photo.bytes) : await pdf.embedJpg(inp.photo.bytes);
      const box = { x: 455, y: 666, w: 95, h: 124 }; const sc = Math.min(box.w / img.width, box.h / img.height);
      pages[0].drawImage(img, { x: box.x + (box.w - img.width * sc) / 2, y: box.y + (box.h - img.height * sc) / 2, width: img.width * sc, height: img.height * sc });
    } catch { /* an unreadable image is simply not drawn; the upload itself stays on file */ }
  }

  if (inp.flatten) {
    form.flatten({ updateFieldAppearances: false });
    // pdf-lib leaves the removed widgets listed in each page's /Annots; drop those dangling references so viewers do not report a damaged file.
    for (const p of pdf.getPages()) {
      const annots = p.node.lookup(PDFName.of("Annots")); if (!(annots instanceof PDFArray)) continue;
      const keep = annots.asArray().filter((r) => !(r instanceof PDFRef) || pdf.context.lookup(r) !== undefined);
      if (keep.length) p.node.set(PDFName.of("Annots"), pdf.context.obj(keep)); else p.node.delete(PDFName.of("Annots"));
    }
  }

  // Annexure page for values that could not fit
  if (annexure.length) {
    const pg = pdf.addPage([595.28, 841.89]); const reg = await getFont("latin"); let y = 790;
    pg.drawText("ANNEXURE — full values of fields that did not fit the printed line", { x: 43, y, size: 11, font: bold, color: rgb(0.79, 0.13, 0.15) }); y -= 18;
    pg.drawText(`Application No. ${inp.applicationNo}`, { x: 43, y, size: 9, font: reg, color: rgb(0.09, 0.11, 0.17) }); y -= 24;
    for (const a of annexure) {
      pg.drawText(a.label, { x: 43, y, size: 8, font: bold, color: rgb(0.09, 0.11, 0.17) }); y -= 12;
      const { font, text } = await prepare(a.value); let line = "";
      for (const word of text.split(" ")) { const t = line ? `${line} ${word}` : word; if (font.widthOfTextAtSize(t, 9) > 500) { pg.drawText(line, { x: 43, y, size: 9, font }); y -= 12; line = word; } else line = t; }
      if (line) { pg.drawText(line, { x: 43, y, size: 9, font }); y -= 18; }
    }
  }
  // Watermarks on every page (including the annexure)
  if (inp.watermark) {
    const label = inp.watermark === "TEST" ? "TEST APPLICATION — NOT FOR ADMISSION" : "DRAFT";
    for (const p of pdf.getPages()) {
      const { width, height } = p.getSize(); const size = inp.watermark === "TEST" ? 34 : 120; const tw = bold.widthOfTextAtSize(label, size);
      p.drawText(label, { x: width / 2 - (tw / 2) * Math.cos(Math.PI / 4), y: height / 2 - (tw / 2) * Math.sin(Math.PI / 4), size, font: bold, color: rgb(0.79, 0.13, 0.15), opacity: 0.16, rotate: degrees(45) });
    }
  }
  // Flattening leaves dangling references to the removed widgets; copying the finished pages into a fresh document keeps only what is used (a clean, warning-free file).
  let out = pdf;
  if (inp.flatten) { out = await PDFDocument.create(); const copied = await out.copyPages(pdf, pdf.getPageIndices()); copied.forEach((pg) => out.addPage(pg)); }
  out.setTitle(`SRU Admission Application ${inp.applicationNo}`); out.setProducer(`SRU Admissions CRM — template ${TEMPLATE_VERSION}`); out.setSubject("Admission application 2027-28"); out.setCreator("SRU Admissions CRM");
  const bytes = await out.save();
  void StandardFonts; void PDFTextField; void PDFCheckBox; void PDFRadioGroup;
  return { bytes, annexure, unsupportedChars: [...unsupported], pages: out.getPageCount() };
}
