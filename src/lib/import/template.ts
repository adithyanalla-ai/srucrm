import { FIELDS, IMPORT_STAGES, PRIORITIES, SOURCE_CATEGORIES, STAGE_LABELS, CONSENT_VALUES } from "./schema";
import { buildXlsx, type SheetSpec } from "./xlsx";
import { csvLine, withBom } from "./csv";

const labels = FIELDS.map((f) => f.label + (f.required ? " *" : ""));
const headerLabels = FIELDS.map((f) => f.label);
const sampleRows = [
  ["Sample Student A", "9000000001", "", "9000000001", "student.a@example.com", "B.Tech", "Computer Science", "12th (Intermediate)", "2026", "78.5", "Telangana", "Hyderabad", "Secunderabad", "Sample Junior College", "Sample Parent A", "9000000003", "Educational Expo", "", "New Lead", "Medium", "", "Met at the expo stall", "Given", "Telugu"],
  ["నమూనా విద్యార్థి B", "+91 90000-00004", "", "", "", "BBA", "", "12th (Intermediate)", "2026", "65", "Telangana", "Warangal", "Warangal", "Sample Degree College", "", "", "Educational Expo", "", "", "", "", "", "", "Telugu"],
].map((r) => FIELDS.map((_, i) => r[i] ?? ""));
void labels;

export function templateCsv(): string {
  return withBom([csvLine(headerLabels), ...sampleRows.map((r) => csvLine(r))].join("\r\n") + "\r\n");
}

export function templateXlsx(counsellors: string[] = []): Uint8Array {
  const idx = (k: string) => FIELDS.findIndex((f) => f.key === k);
  const textCols = FIELDS.map((f, i) => (["mobile", "alternate_mobile", "whatsapp", "parent_mobile", "passing_year", "percentage"].includes(f.key) ? i : -1)).filter((i) => i >= 0);
  const validations: NonNullable<SheetSpec["validations"]> = [
    { col: idx("stage"), list: IMPORT_STAGES.map((s) => STAGE_LABELS[s]) },
    { col: idx("priority"), list: PRIORITIES.map((p) => p[0] + p.slice(1).toLowerCase()) },
    { col: idx("lead_source"), list: [...SOURCE_CATEGORIES] },
    { col: idx("consent"), list: [...CONSENT_VALUES] },
  ];
  const names = counsellors.filter((n) => !/[",]/.test(n));
  if (names.length && names.join(",").length <= 250) validations.push({ col: idx("assignee"), list: names });
  const data: SheetSpec = { name: "Leads", rows: [headerLabels, ...sampleRows], widths: FIELDS.map((f) => Math.max(16, f.label.length + 4)), headerStyle: true, textColumns: textCols, freezeHeader: true, validations };
  const help: SheetSpec = {
    name: "Instructions", wrap: true, widths: [28, 18, 90],
    rows: [
      ["Column", "Required?", "What to enter"],
      ...FIELDS.map((f) => [f.label, f.required ? "Required" : "Optional", f.help]),
      ["", "", ""],
      ["Rules", "", "The first row of the Leads sheet must be the column headers. Delete the two sample rows before uploading — they are rejected if left in."],
      ["", "", "Mobile numbers must be real 10-digit Indian mobiles. Keep the column formatted as Text so Excel does not shorten them."],
      ["", "", "Existing students are recognised by mobile number or e-mail and get a repeat-enquiry record; their owner and history are never changed."],
      ["", "", "Formulas are never run and macros are not accepted. Maximum 10,000 rows and 4 MB per file."],
      ["", "", "Importing a file does not give permission to message anyone. Use Consent Status to record the permission you actually hold."],
    ],
  };
  return buildXlsx([data, help]);
}
