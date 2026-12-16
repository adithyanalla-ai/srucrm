import Papa from "papaparse";
import { ImportError, LIMITS, listSheets, readSheet, type Parsed } from "./xlsx";

export type UploadKind = "xlsx" | "csv";
export type SheetChoice = { name: string; hidden: boolean };
export type ParseResult =
  | { needsSheet: true; sheets: SheetChoice[] }
  | { needsSheet?: false; kind: UploadKind; sheetName: string | null; parsed: Parsed };

export function detectKind(fileName: string, bytes: Uint8Array): UploadKind {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName.trim())?.[1]?.toLowerCase();
  if (ext === "xlsm" || ext === "xlsb" || ext === "xls") throw new ImportError("Only .xlsx and .csv files are accepted. Open the file in Excel and use Save As → Excel Workbook (.xlsx).");
  if (ext !== "xlsx" && ext !== "csv") throw new ImportError("Only .xlsx and .csv files are accepted.");
  const zip = bytes.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (ext === "xlsx" && !zip) throw new ImportError("This file is not a real .xlsx workbook (its contents do not match its extension).");
  if (ext === "csv" && zip) throw new ImportError("This file is a workbook saved with a .csv extension. Save it as CSV UTF-8, or upload it as .xlsx.");
  return ext;
}

export function parseCsv(bytes: Uint8Array): Parsed {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new ImportError("This CSV is not UTF-8 encoded, so Telugu/Hindi text would be corrupted. In Excel choose Save As → CSV UTF-8 (Comma delimited)."); }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.includes("\u0000")) throw new ImportError("This file does not look like a text CSV.");
  const first = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, "");
  const delimiter = [",", ";", "\t", "|"].map((d) => [d, first.split(d).length - 1] as const).sort((a, b) => b[1] - a[1])[0];
  const out = Papa.parse<string[]>(text, { skipEmptyLines: false, delimiter: delimiter[1] > 0 ? delimiter[0] : "," });   // Excel in some locales writes ; or tab
  const lines = out.data as string[][];
  const rows: { n: number; cells: string[] }[] = [];
  let width = 0;
  lines.forEach((cells, i) => {
    if (!cells.some((c) => c != null && String(c).trim())) return;
    const c = cells.map((x) => String(x ?? "").slice(0, LIMITS.maxCellChars));
    width = Math.max(width, c.length); rows.push({ n: i + 1, cells: c });
    if (rows.length > LIMITS.maxRows + 1) throw new ImportError(`This file has more than ${LIMITS.maxRows.toLocaleString("en-IN")} data rows. Split it and import it in parts.`);
  });
  if (!rows.length) throw new ImportError("This file is empty.");
  if (width > LIMITS.maxCols) throw new ImportError(`This file has more than ${LIMITS.maxCols} columns.`);
  const [head, ...rest] = rows;
  return { headers: Array.from({ length: width }, (_, i) => (head.cells[i] ?? "").trim()), headerRow: head.n,
    rows: rest.map((r) => ({ n: r.n, cells: Array.from({ length: width }, (_, i) => r.cells[i] ?? "") })), warnings: [] };
}

export function parseUpload(fileName: string, bytes: Uint8Array, sheet?: string | null): ParseResult {
  if (bytes.length === 0) throw new ImportError("This file is empty.");
  if (bytes.length > LIMITS.maxFileBytes) throw new ImportError(`The file is larger than ${LIMITS.maxFileBytes / 1048576} MB. Split it and import it in parts.`, 413);
  const kind = detectKind(fileName, bytes);
  if (kind === "csv") return { kind, sheetName: null, parsed: parseCsv(bytes) };
  const { sheets, parts } = listSheets(bytes);
  const visible = sheets.filter((s) => !s.hidden);
  const chosen = sheet ? sheets.find((s) => s.name === sheet) : visible.length === 1 ? visible[0] : undefined;
  if (sheet && !chosen) throw new ImportError("That worksheet was not found in the file.");
  if (!chosen) return { needsSheet: true, sheets: visible.map((s) => ({ name: s.name, hidden: s.hidden })) };
  const parsed = readSheet(parts, chosen);
  if (parsed.rows.length === 0) throw new ImportError("The sheet only has a header row and no students.");
  return { kind, sheetName: chosen.name, parsed };
}
