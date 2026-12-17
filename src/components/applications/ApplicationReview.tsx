"use client";
import { FIELDS, QUAL_ROWS, qualRowRelevant, STEPS, type AppData, type FieldDef } from "@/lib/applications/template";

export function displayValue(def: FieldDef, d: AppData): string {
  const v = d[def.name];
  if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) return "";
  if (def.kind === "checkbox") return v === true ? "Yes" : "";
  if (Array.isArray(v)) return v.map((x) => def.options?.find((o) => o.v === x)?.l ?? x).join(", ");
  if (def.kind === "radio") return def.options?.find((o) => o.v === v)?.l ?? String(v);
  if (def.kind === "date") { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v)); return m ? `${m[3]}/${m[2]}/${m[1]}` : String(v); }
  return String(v);
}

/** Read-only view of an application, grouped like the printed form. `onEdit` adds an "Edit" link per step (drafts only). */
export function ApplicationReview({ data, problems = {}, onEdit }: { data: AppData; problems?: Record<string, string>; onEdit?: (step: number) => void }) {
  return (
    <div className="space-y-4">
      {STEPS.map((st) => {
        const defs = FIELDS.filter((f) => f.step === st.n && (!f.when || f.when(data)));
        return (
          <section key={st.n} className="rounded-xl border border-app-border bg-white">
            <header className="flex items-center justify-between border-b border-app-border px-4 py-2"><h3 className="text-sm font-bold">{st.n}. {st.title} <span className="ml-1 text-[11px] font-normal text-app-muted">{st.sub}</span></h3>{onEdit && <button type="button" className="text-xs font-semibold text-brand-orange" onClick={() => onEdit(st.n)}>Edit</button>}</header>
            <dl className="grid gap-x-6 gap-y-2 px-4 py-3 text-sm sm:grid-cols-2">
              {defs.map((f) => { const val = displayValue(f, data); const bad = problems[f.name];
                return <div key={f.name} className={f.kind === "multi" || f.kind === "checkbox" || f.name === "address_line" ? "sm:col-span-2" : ""}><dt className="text-[11px] font-semibold uppercase tracking-wide text-app-muted">{f.kind === "checkbox" ? "Confirmation" : f.label}</dt>
                  <dd className={bad ? "text-danger" : ""}>{val || <span className={bad ? "font-semibold" : "text-app-muted"}>{bad ?? "—"}</span>}{f.kind === "checkbox" && val ? <span className="ml-1 text-xs text-app-muted">— {f.label}</span> : null}</dd></div>; })}
              {st.n === 4 && (
                <div className="sm:col-span-2"><table className="w-full text-xs"><thead><tr className="text-left text-app-muted"><th className="py-1">Qualification</th><th>Board / University</th><th>Year</th><th>Percentage / CGPA</th></tr></thead><tbody>
                  {QUAL_ROWS.filter((r) => qualRowRelevant(data, r.key)).map((r) => <tr key={r.key} className="border-t border-app-border"><td className="py-1 font-semibold">{r.label}</td>{(["board", "year", "score"] as const).map((c) => { const k = `${r.key}_${c}`; return <td key={c} className={problems[k] ? "text-danger" : ""}>{String(data[k] ?? "") || (problems[k] ? "Required" : "—")}</td>; })}</tr>)}
                </tbody></table></div>
              )}
            </dl>
          </section>
        );
      })}
    </div>
  );
}
