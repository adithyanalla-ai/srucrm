/**
 * Minimal, hardened .xlsx reader/writer built on fflate (maintained, no native code, no known advisories).
 *
 * Security properties (deliberate):
 *  - The archive is inflated through a STREAMING decoder that counts real decompressed bytes and aborts past a hard cap,
 *    so a zip bomb cannot exhaust memory no matter what the headers claim.
 *  - Only workbook.xml, its relationships, sharedStrings.xml and worksheet parts are ever inflated. Everything else
 *    (media, embeddings, external links, ActiveX…) is ignored and never read.
 *  - Macro-enabled workbooks (vbaProject.bin) are rejected. Formulas are NEVER evaluated: a formula cell contributes only
 *    the value stored in the file, as plain text. External links are never followed.
 *  - No DOM/XML entity expansion: values are extracted with bounded regexes and a fixed entity table.
 */
import { Unzip, UnzipInflate, strFromU8, strToU8, zipSync } from "fflate";

export class ImportError extends Error { constructor(message: string, public status = 422) { super(message); } }

export const LIMITS = {
  maxFileBytes: 4 * 1024 * 1024,        // Vercel rejects request bodies above 4.5 MB
  maxInflatedBytes: 40 * 1024 * 1024,   // real decompressed bytes of the parts we read
  maxZipEntries: 400,
  maxRows: 10_000,
  maxCols: 60,
  maxCellChars: 500,
} as const;

const ENT: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
export const unescapeXml = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, g: string) => {
  if (g[0] === "#") { const cp = g[1].toLowerCase() === "x" ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10); return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""; }
  return ENT[g.toLowerCase()] ?? m;
});
const escapeXml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

/** Excel serialises numbers in General format; turn them into plain digit strings (no exponent, no ".0"). */
export function numberText(v: string): string {
  const s = v.trim();
  if (/^-?\d+\.0+$/.test(s)) return s.replace(/\.0+$/, "");
  if (/e/i.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n) && Math.abs(n) < 1e21) return Number.isInteger(n) ? BigInt(n).toString() : String(n);
  }
  return s;
}

function inflateParts(buf: Uint8Array, wanted: (name: string) => boolean): { parts: Map<string, Uint8Array>; names: string[] } {
  const parts = new Map<string, Uint8Array>(); const names: string[] = [];
  let total = 0; let failure: ImportError | null = null;
  const uz = new Unzip(); uz.register(UnzipInflate);
  uz.onfile = (f) => {
    names.push(f.name);
    if (names.length > LIMITS.maxZipEntries) { failure ??= new ImportError("This workbook contains too many internal parts."); return; }
    if (!wanted(f.name)) return;
    const chunks: Uint8Array[] = [];
    f.ondata = (err, chunk, final) => {
      if (failure) return;
      if (err) { failure = new ImportError("The workbook could not be read. Please re-save it as .xlsx."); return; }
      total += chunk.length;
      if (total > LIMITS.maxInflatedBytes) { failure = new ImportError(`The workbook expands to more than ${LIMITS.maxInflatedBytes / 1048576} MB when decompressed and was rejected.`); return; }
      chunks.push(chunk);
      if (final) { const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; } parts.set(f.name, out); }
    };
    f.start();
  };
  try { uz.push(buf, true); } catch { throw failure ?? new ImportError("The workbook could not be read. Please re-save it as .xlsx."); }
  if (failure) throw failure;
  return { parts, names };
}

const attr = (tag: string, name: string) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag); return m ? unescapeXml(m[1]) : null; };
const colIndex = (ref: string) => { let n = 0; for (const ch of ref.replace(/[^A-Za-z]/g, "")) n = n * 26 + (ch.toUpperCase().charCodeAt(0) - 64); return n - 1; };
const textOf = (xml: string) => { let out = ""; for (const m of xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) out += m[1]; return unescapeXml(out); };

export type SheetInfo = { name: string; path: string; hidden: boolean };
export type ParsedRow = { n: number; cells: string[] };
export type Parsed = { headers: string[]; headerRow: number; rows: ParsedRow[]; warnings: string[] };

export function listSheets(buf: Uint8Array): { sheets: SheetInfo[]; names: string[]; parts: Map<string, Uint8Array> } {
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new ImportError("This file is not a valid .xlsx workbook.");
  const probe = inflateParts(buf, (n) => n === "xl/workbook.xml" || n === "xl/_rels/workbook.xml.rels" || n === "xl/sharedStrings.xml" || /^xl\/worksheets\/[^/]+\.xml$/.test(n));
  if (probe.names.some((n) => /vbaProject\.bin$/i.test(n))) throw new ImportError("Macro-enabled workbooks are not accepted. Save the file as a plain .xlsx and try again.");
  const wb = probe.parts.get("xl/workbook.xml"); const rels = probe.parts.get("xl/_rels/workbook.xml.rels");
  if (!wb || !rels) throw new ImportError("This file is not a valid .xlsx workbook.");
  const relMap = new Map<string, string>();
  for (const m of strFromU8(rels).matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id"); let t = attr(m[0], "Target"); const mode = attr(m[0], "TargetMode");
    if (!id || !t || mode === "External") continue;
    t = t.startsWith("/") ? t.slice(1) : "xl/" + t.replace(/^\.\//, "");
    relMap.set(id, t);
  }
  const sheets: SheetInfo[] = [];
  for (const m of strFromU8(wb).matchAll(/<sheet\b[^>]*>/g)) {
    const rid = attr(m[0], "r:id") ?? attr(m[0], "id"); const path = rid ? relMap.get(rid) : undefined;
    if (path && /^xl\/worksheets\/[^/]+\.xml$/.test(path)) sheets.push({ name: attr(m[0], "name") ?? `Sheet ${sheets.length + 1}`, path, hidden: /^(hidden|veryHidden)$/.test(attr(m[0], "state") ?? "") });
  }
  if (!sheets.length) throw new ImportError("This workbook has no worksheets.");
  return { sheets, names: probe.names, parts: probe.parts };
}

export function readSheet(parts: Map<string, Uint8Array>, sheet: SheetInfo): Parsed {
  const raw = parts.get(sheet.path);
  if (!raw) throw new ImportError("The selected worksheet could not be read.");
  const shared: string[] = [];
  const ss = parts.get("xl/sharedStrings.xml");
  if (ss) for (const m of strFromU8(ss).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) shared.push(textOf(m[1]));
  const warnings: string[] = []; let formulaCells = 0;
  const xml = strFromU8(raw);
  const all: ParsedRow[] = []; let maxCol = 0; let auto = 0;
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    auto++;
    const n = Number(attr(rm[1], "r")) || auto;
    const cells: string[] = [];
    if (rm[2]) {
      let pos = 0;
      for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(cm[1], "r"); const idx = ref ? colIndex(ref) : pos; pos = idx + 1;
        if (idx >= LIMITS.maxCols) { if (cm[2] && /<v>|<is>/.test(cm[2])) maxCol = Math.max(maxCol, idx + 1); continue; }
        const t = attr(cm[1], "t"); const inner = cm[2] ?? "";
        if (/<f\b/.test(inner)) formulaCells++;
        let val = "";
        if (t === "inlineStr") val = textOf(inner);
        else {
          const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
          if (v !== undefined) {
            const u = unescapeXml(v);
            if (t === "s") val = shared[Number(u)] ?? "";
            else if (t === "str") val = u;
            else if (t === "b") val = u === "1" ? "TRUE" : "FALSE";
            else if (t === "e") val = "";
            else val = numberText(u);
          }
        }
        cells[idx] = val.length > LIMITS.maxCellChars ? val.slice(0, LIMITS.maxCellChars) : val;
        if (val.trim()) maxCol = Math.max(maxCol, idx + 1);
      }
    }
    if (cells.some((c) => c && c.trim())) {
      all.push({ n, cells });
      if (all.length > LIMITS.maxRows + 1) throw new ImportError(`This sheet has more than ${LIMITS.maxRows.toLocaleString("en-IN")} data rows. Split the file and import it in parts.`);
    }
  }
  if (maxCol > LIMITS.maxCols) throw new ImportError(`This sheet has more than ${LIMITS.maxCols} columns.`);
  if (!all.length) throw new ImportError("This sheet is empty.");
  if (formulaCells) warnings.push(`${formulaCells} formula cell(s) were read as their stored values only; formulas are never executed.`);
  const [head, ...rows] = all;
  const width = Math.max(maxCol, head.cells.length);
  const headers = Array.from({ length: width }, (_, i) => (head.cells[i] ?? "").trim());
  return { headers, headerRow: head.n, rows: rows.map((r) => ({ n: r.n, cells: Array.from({ length: width }, (_, i) => r.cells[i] ?? "") })), warnings };
}

// ─────────────────────────────── writer (templates) ───────────────────────────────
export type Cell = string | number;
export type SheetSpec = {
  name: string; rows: Cell[][]; widths?: number[]; headerStyle?: boolean; textColumns?: number[]; freezeHeader?: boolean;
  validations?: { col: number; list: string[]; firstRow?: number; lastRow?: number; prompt?: string }[]; wrap?: boolean;
};
const colName = (i: number) => { let s = ""; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

function sheetXml(sp: SheetSpec): string {
  const textCols = new Set(sp.textColumns ?? []);
  let x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">';
  if (sp.freezeHeader) x += '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>';
  if (sp.widths) x += "<cols>" + sp.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("") + "</cols>";
  x += "<sheetData>";
  sp.rows.forEach((row, r) => {
    x += `<row r="${r + 1}">`;
    row.forEach((v, c) => {
      const ref = colName(c) + (r + 1);
      const style = r === 0 && sp.headerStyle ? 1 : sp.wrap ? 3 : textCols.has(c) ? 2 : 0;
      // always written as text: the template can never smuggle in a formula, and mobiles keep their digits
      x += `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(v))}</t></is></c>`;
    });
    x += "</row>";
  });
  x += "</sheetData>";
  if (sp.validations?.length) {
    x += `<dataValidations count="${sp.validations.length}">`;
    for (const v of sp.validations) {
      const first = v.firstRow ?? 2, last = v.lastRow ?? 2001; const c = colName(v.col);
      x += `<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" errorTitle="Not a valid value" error="Choose a value from the list." sqref="${c}${first}:${c}${last}"><formula1>"${escapeXml(v.list.join(","))}"</formula1></dataValidation>`;
    }
    x += "</dataValidations>";
  }
  return x + "</worksheet>";
}

export function buildXlsx(sheets: SheetSpec[]): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const put = (n: string, s: string) => { files[n] = strToU8(s); };
  put("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") + "</Types>");
  put("_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  put("xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + sheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") + "</sheets></workbook>");
  put("xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  put("xl/styles.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEA580C"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  sheets.forEach((s, i) => put(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)));
  return zipSync(files, { level: 6 });
}
