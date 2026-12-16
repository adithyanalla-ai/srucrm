/** CSV output helpers. Every cell passes through the formula-injection neutraliser: a leading = + - @ tab or CR is prefixed with an apostrophe. */
export const csvCell = (v: unknown): string => {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csvLine = (cells: unknown[]) => cells.map(csvCell).join(",");
export const withBom = (csv: string) => "﻿" + csv;
