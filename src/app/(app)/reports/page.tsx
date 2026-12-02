import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { requireCtx } from "@/server/context";
import { requirePermission } from "@/server/page";
import { hrReports, type ExportKind } from "@/server/services/reports";
import { kes } from "@/components/people";
import { Empty, PageHeader, fmtDate } from "@/components/ui";

export const metadata: Metadata = { title: "Reports" };

type Row = { key: string; n: number };

function Card({ title, sub, exports = [], children, className = "" }: { title: string; sub?: string; exports?: { kind: ExportKind; label: string }[]; children: React.ReactNode; className?: string }) {
  return (
    <section className={`card min-w-0 p-5 ${className}`}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold">{title}</h2>
          {sub && <p className="text-sm text-stone-500">{sub}</p>}
        </div>
        {exports.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {exports.map((e) => (
              <a key={e.kind} href={`/api/reports/${e.kind}`} className="btn-secondary h-8 px-3 text-xs" download>
                <Download className="size-3.5" /> {e.label}
              </a>
            ))}
          </div>
        )}
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[13px] text-stone-500">{label}</p>
      <p className="mt-0.5 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="text-xs text-stone-500">{hint}</p>}
    </div>
  );
}

/** Labelled horizontal bars, longest first. */
function Bars({ rows, format = (n) => String(n), label = "" }: { rows: Row[]; format?: (n: number) => string; label?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  if (!rows.length) return <p className="text-sm text-stone-500">Nothing yet.</p>;
  return (
    <ul className="space-y-2 text-sm" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,38%)_minmax(0,1fr)_auto] items-center gap-3">
          <span className="truncate text-stone-600" title={r.key}>{r.key}</span>
          <span className="h-2.5 overflow-hidden rounded-full bg-stone-100">
            <span className="block h-full rounded-full bg-stone-800" style={{ width: `${(r.n / max) * 100}%` }} />
          </span>
          <span className="text-right font-medium tabular-nums">{format(r.n)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Hires and leavers side by side, month by month. */
function Months({ months }: { months: { label: string; key: string; hires: number; leavers: number }[] }) {
  const max = Math.max(1, ...months.flatMap((m) => [m.hires, m.leavers]));
  return (
    <div>
      <div className="flex h-36 items-end gap-1.5 border-b border-stone-200" role="img" aria-label={months.map((m) => `${m.label}: ${m.hires} hired, ${m.leavers} left`).join("; ")}>
        {months.map((m) => (
          <div key={m.key} className="flex h-full flex-1 items-end justify-center gap-0.5" title={`${m.label}: ${m.hires} hired, ${m.leavers} left`}>
            <span className="w-1/2 max-w-3 rounded-t bg-stone-800" style={{ height: `${(m.hires / max) * 100}%`, minHeight: m.hires ? 3 : 0 }} />
            <span className="w-1/2 max-w-3 rounded-t bg-amber-400" style={{ height: `${(m.leavers / max) * 100}%`, minHeight: m.leavers ? 3 : 0 }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-1.5 text-[11px] text-stone-500">
        {months.map((m) => <span key={m.key} className="flex-1 text-center">{m.label}</span>)}
      </div>
      <p className="mt-3 flex gap-4 text-xs text-stone-600">
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-stone-800" /> Hired</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-amber-400" /> Left</span>
      </p>
    </div>
  );
}

const FUNNEL = [
  { key: "applied", label: "Applied", short: "Applied" },
  { key: "shortlisted", label: "Shortlisted", short: "Shortlist" },
  { key: "interview", label: "Interviewed", short: "Interview" },
  { key: "offer", label: "Offered", short: "Offer" },
  { key: "hired", label: "Hired", short: "Hired" },
] as const;
type Funnel = Record<(typeof FUNNEL)[number]["key"], number>;

function FunnelBars({ f }: { f: Funnel }) {
  return (
    <ol className="space-y-2 text-sm">
      {FUNNEL.map((s, i) => {
        const prev = i ? f[FUNNEL[i - 1].key] : f.applied;
        const pct = prev ? Math.round((f[s.key] / prev) * 100) : 0;
        return (
          <li key={s.key} className="grid grid-cols-[6.5rem_minmax(0,1fr)_auto] items-center gap-3">
            <span className="text-stone-600">{s.label}</span>
            <span className="h-6 overflow-hidden rounded-md bg-stone-100">
              {f[s.key] > 0 && (
                <span className="flex h-full items-center rounded-md bg-stone-800 px-2 text-xs font-medium text-white" style={{ width: `${Math.max((f[s.key] / f.applied) * 100, 8)}%` }}>
                  {f[s.key]}
                </span>
              )}
            </span>
            <span className="w-12 text-right text-xs text-stone-500 tabular-nums">{i ? `${pct}%` : ""}</span>
          </li>
        );
      })}
    </ol>
  );
}

export default async function ReportsPage() {
  const ctx = await requireCtx();
  await requirePermission(ctx, "report:read");
  const r = await hrReports(ctx);
  const nothing = !r.people && !r.leave && !r.hiring && !r.performance && !r.discipline && !r.payroll;

  return (
    <>
      <PageHeader title="Reports" subtitle={`Worked out live from the records, as of ${fmtDate(r.asOf)}. Downloads open in Excel or Google Sheets.`} />
      {nothing && <Empty>Your role can open Reports, but not the records any report is built from.</Empty>}

      <div className="grid gap-6 xl:grid-cols-2">
        {r.people && (
          <>
            <Card title="Headcount" sub={`${r.people.onProbation} on probation`} exports={[{ kind: "headcount", label: "Staff list" }]}>
              <div className="mb-5 grid grid-cols-3 gap-4">
                <Stat label="People" value={r.people.headcount} />
                <Stat label="Women" value={r.people.byGender.find((g) => g.key === "Women")?.n ?? 0} />
                <Stat label="Men" value={r.people.byGender.find((g) => g.key === "Men")?.n ?? 0} />
              </div>
              <h3 className="mb-2 text-sm font-medium text-stone-500">By department</h3>
              <Bars rows={r.people.byDepartment} label="Headcount by department" />
              <div className="mt-5 grid gap-5">
                <div><h3 className="mb-2 text-sm font-medium text-stone-500">By type</h3><Bars rows={r.people.byType} label="Headcount by employment type" /></div>
                <div><h3 className="mb-2 text-sm font-medium text-stone-500">By grade</h3><Bars rows={r.people.byGrade} label="Headcount by grade" /></div>
              </div>
            </Card>

            <Card title="Hires and leavers" sub="The last 12 months" exports={[{ kind: "leavers", label: "Leavers" }]}>
              <div className="mb-5 grid grid-cols-3 gap-4">
                <Stat label="Hired this year" value={r.people.hiresThisYear} />
                <Stat label="Left this year" value={r.people.leaversThisYear} />
                <Stat label="Turnover" value={`${r.people.turnover}%`} hint={`${r.people.leavers12} left in 12 months`} />
              </div>
              <Months months={r.people.months} />
              <h3 className="mt-5 mb-2 text-sm font-medium text-stone-500">Why people left (12 months)</h3>
              <Bars rows={r.people.leaveReasons} label="Reasons for leaving" />
            </Card>
          </>
        )}

        {r.leave && (
          <Card title={`Leave in ${r.leave.year}`} sub="Approved leave" exports={[{ kind: "leave", label: "Leave taken" }]}>
            <div className="mb-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Stat label="Days taken" value={r.leave.days} />
              <Stat label="Per person" value={r.leave.perPerson} hint="days" />
              <Stat label="Away today" value={r.leave.awayToday} />
              <Stat label="Waiting" value={r.leave.pending} hint="for a decision" />
            </div>
            <h3 className="mb-2 text-sm font-medium text-stone-500">Days by type</h3>
            <Bars rows={r.leave.byType.map((t) => ({ key: t.key, n: t.days }))} label="Leave days by type" />
          </Card>
        )}

        {r.hiring && (
          <Card title="Hiring" sub={`${r.hiring.openVacancies} job${r.hiring.openVacancies === 1 ? "" : "s"} open`} exports={[{ kind: "hiring", label: "Applications" }]}>
            <div className="mb-5 grid grid-cols-2 gap-4">
              <Stat label="Applications" value={r.hiring.overall.applied} />
              <Stat label="Time to hire" value={r.hiring.timeToHire != null ? `${r.hiring.timeToHire} days` : "–"} hint="from applying to joining" />
            </div>
            <h3 className="mb-2 text-sm font-medium text-stone-500">How far applicants get</h3>
            <FunnelBars f={r.hiring.overall} />
            {r.hiring.jobs.length > 0 && (
              <div className="mt-5 overflow-x-auto">
                <table className="data-table">
                  <thead><tr><th>Job</th>{FUNNEL.map((s) => <th key={s.key} className="px-2 text-right" title={s.label}>{s.short}</th>)}</tr></thead>
                  <tbody>
                    {r.hiring.jobs.map((j) => (
                      <tr key={j.id}>
                        <td><Link href={`/recruitment/vacancies/${j.id}`} className="font-medium hover:underline">{j.title}</Link><span className="block text-xs text-stone-500">{j.status === "open" ? "Open" : j.status === "filled" ? "Filled" : "Closed"}</span></td>
                        {FUNNEL.map((s) => <td key={s.key} className="px-2 text-right tabular-nums">{j[s.key]}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}

        {r.performance && (
          <Card title="Performance" sub={`${r.performance.cycle.name} · ${r.performance.cycle.status === "open" ? `due ${fmtDate(r.performance.cycle.dueOn)}` : "closed"}`}>
            <div className="mb-5 grid grid-cols-3 gap-4">
              <Stat label="Complete" value={`${r.performance.done} of ${r.performance.total}`} />
              <Stat label="Average" value={r.performance.average != null ? r.performance.average.toFixed(1) : "–"} hint="out of 5" />
              <Stat label="Disagreed" value={r.performance.disagreed} />
            </div>
            <h3 className="mb-2 text-sm font-medium text-stone-500">Overall ratings</h3>
            <Bars rows={r.performance.spread} label="Overall ratings" />
            <Link href={`/performance/cycles/${r.performance.cycle.id}`} className="mt-4 inline-block text-sm text-brand-700 hover:underline">Open the cycle →</Link>
          </Card>
        )}

        {r.discipline && (
          <Card title="Discipline" sub="Counts only: names stay in the cases">
            <div className="mb-5 grid grid-cols-2 gap-4">
              <Stat label="Open cases" value={r.discipline.open} />
              <Stat label="Opened this year" value={r.discipline.thisYear} />
            </div>
            <h3 className="mb-2 text-sm font-medium text-stone-500">Warnings on file</h3>
            <Bars rows={r.discipline.warnings} label="Live warnings" />
          </Card>
        )}

        {r.payroll && (
          <Card title="Monthly basic pay" sub="Current staff, before allowances and deductions" exports={[{ kind: "payroll", label: "Pay list" }]}>
            <div className="mb-5 grid grid-cols-2 gap-4">
              <Stat label="Total a month" value={kes(r.payroll.total)} />
              <Stat label="Average" value={kes(r.payroll.average)} />
            </div>
            <h3 className="mb-2 text-sm font-medium text-stone-500">By department</h3>
            <Bars rows={r.payroll.byDepartment} format={kes} label="Monthly basic pay by department" />
          </Card>
        )}
      </div>
    </>
  );
}
