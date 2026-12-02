import { connectDB } from "@/lib/db";
import { toISODate } from "@/lib/leaveDays";
import { GRADES } from "@/lib/grades";
import { Employee, type EmployeeRecord } from "../models/Employee";
import { Department } from "../models/Department";
import { LeaveRequest } from "../models/Leave";
import { Application, Vacancy } from "../models/Recruitment";
import { Separation } from "../models/Separation";
import { Review, ReviewCycle } from "../models/Performance";
import { DisciplinaryCase } from "../models/Discipline";
import { authorize, has, hasScope } from "../authz";
import { record } from "../audit";
import { ForbiddenError } from "../errors";
import type { Ctx } from "../context";
import { standingDecision, OUTCOME_LABELS, WARNING_MONTHS } from "./discipline";
import { ratingLabel } from "@/lib/ratings";
import type { Types } from "mongoose";

/**
 * HR reports: the organisation in numbers, worked out live from the records.
 * Needs report:read. Each section also needs the access its data needs, so a
 * report never shows more than its reader could see record by record:
 *   headcount, hires and leavers   employee:read@all
 *   leave                          leave:read@all
 *   hiring                         recruitment:manage or application:review
 *   performance                    performance:read@all or performance:manage
 *   discipline (counts only)       discipline:read@all or discipline:manage
 *   payroll                        employee.pay:read@all
 */

type Stored = EmployeeRecord & { _id: Types.ObjectId };
const DAY = 86_400_000;
const today = (now: Date) => toISODate(new Date(now.getTime() + 3 * 3_600_000)); // Nairobi
const MONTH = new Intl.DateTimeFormat("en-KE", { month: "short", timeZone: "UTC" });

export const SEPARATION_LABELS: Record<string, string> = {
  resignation: "Resignation", retirement: "Retirement", termination: "Termination", end_of_contract: "End of contract",
};

export function reportAccess(ctx: Ctx) {
  const on = has(ctx, "report:read");
  return {
    any: on,
    people: on && hasScope(ctx, "employee:read", "all"),
    leave: on && hasScope(ctx, "leave:read", "all"),
    hiring: on && (has(ctx, "recruitment:manage") || has(ctx, "application:review")),
    performance: on && (has(ctx, "performance:manage") || hasScope(ctx, "performance:read", "all")),
    discipline: on && (has(ctx, "discipline:manage") || hasScope(ctx, "discipline:read", "all")),
    payroll: on && hasScope(ctx, "employee.pay:read", "all"),
  };
}

/** Was this person on the payroll on this day? */
const employedOn = (e: Pick<Stored, "hireDate" | "separationDate">, day: Date) =>
  new Date(e.hireDate) <= day && (!e.separationDate || new Date(e.separationDate) > day);

/** The last 12 calendar months, oldest first, ending with this one. */
function lastTwelveMonths(now: Date) {
  return Array.from({ length: 12 }, (_, i) => {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + i, 1));
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    return { start, end, label: MONTH.format(start), key: toISODate(start).slice(0, 7) };
  });
}

/** Everything the Reports page shows, for this reader. */
export async function hrReports(ctx: Ctx, now = new Date()) {
  authorize(ctx, "report:read");
  const can = reportAccess(ctx);
  await connectDB();
  const yearStart = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
  const yearAgo = new Date(now.getTime() - 365 * DAY);
  const [people, depts] = await Promise.all([
    Employee.find().select("firstName lastName departmentId grade employmentType gender status hireDate separationDate pay.basicSalary").lean<Stored[]>(),
    Department.find().select("name").lean(),
  ]);
  const deptName = new Map(depts.map((d) => [String(d._id), d.name]));
  const current = people.filter((p) => p.status !== "separated");
  const count = <K extends string>(xs: K[]) => [...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<K, number>())].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n);

  // ---- People: headcount, hires and leavers, turnover
  let peopleReport = null;
  if (can.people) {
    const months = lastTwelveMonths(now).map((m) => ({
      ...m,
      hires: people.filter((p) => new Date(p.hireDate) >= m.start && new Date(p.hireDate) < m.end).length,
      leavers: people.filter((p) => p.separationDate && new Date(p.separationDate) >= m.start && new Date(p.separationDate) < m.end).length,
    }));
    const leavers12 = people.filter((p) => p.separationDate && new Date(p.separationDate) > yearAgo && new Date(p.separationDate) <= now);
    const reasons = new Map(
      (await Separation.find({ employeeId: { $in: leavers12.map((p) => p._id) }, completedAt: { $ne: null } }).select("employeeId kind").lean())
        .map((s) => [String(s.employeeId), SEPARATION_LABELS[s.kind] ?? s.kind]),
    );
    const average = (current.length + people.filter((p) => employedOn(p, yearAgo)).length) / 2;
    peopleReport = {
      headcount: current.length,
      onProbation: current.filter((p) => p.status === "probation").length,
      byDepartment: count(current.map((p) => deptName.get(String(p.departmentId)) ?? "Unknown")),
      byType: count(current.map((p) => ({ permanent: "Permanent", contract: "Contract", intern: "Intern" })[p.employmentType] ?? p.employmentType)),
      byGender: count(current.map((p) => (p.gender === "female" ? "Women" : "Men"))),
      byGrade: GRADES.map((g) => ({ key: `${g.code} · ${g.name}`, n: current.filter((p) => p.grade === g.code).length })).filter((g) => g.n > 0),
      hiresThisYear: people.filter((p) => new Date(p.hireDate) >= yearStart && new Date(p.hireDate) <= now).length,
      leaversThisYear: people.filter((p) => p.separationDate && new Date(p.separationDate) >= yearStart && new Date(p.separationDate) <= now).length,
      months: months.map(({ label, key, hires, leavers }) => ({ label, key, hires, leavers })),
      leavers12: leavers12.length,
      // Leavers in the last 12 months over the average headcount across them (start and end).
      turnover: average ? Math.round((leavers12.length / average) * 1000) / 10 : 0,
      leaveReasons: count(leavers12.map((p) => reasons.get(String(p._id)) ?? "Recorded before Kilele")),
    };
  }

  // ---- Leave this year
  let leaveReport = null;
  if (can.leave) {
    const year = now.getUTCFullYear();
    const t = today(now);
    const requests = await LeaveRequest.find({ year }).select("typeName days start end workflow.status").lean();
    const approved = requests.filter((r) => r.workflow.status === "approved");
    const byType = new Map<string, { days: number; requests: number }>();
    for (const r of approved) {
      const x = byType.get(r.typeName) ?? { days: 0, requests: 0 };
      byType.set(r.typeName, { days: x.days + r.days, requests: x.requests + 1 });
    }
    const days = approved.reduce((s, r) => s + r.days, 0);
    leaveReport = {
      year,
      days,
      perPerson: current.length ? Math.round((days / current.length) * 10) / 10 : 0,
      byType: [...byType].map(([key, v]) => ({ key, ...v })).sort((a, b) => b.days - a.days),
      awayToday: approved.filter((r) => r.start <= t && r.end >= t).length,
      pending: requests.filter((r) => r.workflow.status === "pending").length,
      rejected: requests.filter((r) => r.workflow.status === "rejected").length,
    };
  }

  // ---- Hiring: how far applicants get, per job and overall
  let hiringReport = null;
  if (can.hiring) {
    const [vacancies, apps] = await Promise.all([
      Vacancy.find().select("title status openings hired publishedAt closesOn").sort({ publishedAt: -1 }).lean(),
      Application.find().select("vacancyId stage history.stage history.at createdAt").lean(),
    ]);
    const reached = (a: (typeof apps)[number]) => {
      const s = new Set([a.stage, ...a.history.map((h) => h.stage)]);
      const hired = s.has("hired");
      const offer = hired || s.has("offer") || s.has("accepted") || s.has("declined");
      const interview = offer || s.has("interview");
      const shortlisted = interview || s.has("shortlisted");
      return { applied: true, shortlisted, interview, offer, hired };
    };
    const funnel = (xs: typeof apps) => {
      const r = xs.map(reached);
      return { applied: r.length, shortlisted: r.filter((x) => x.shortlisted).length, interview: r.filter((x) => x.interview).length, offer: r.filter((x) => x.offer).length, hired: r.filter((x) => x.hired).length };
    };
    const hireDays = apps
      .map((a) => ({ a, at: a.history.find((h) => h.stage === "hired")?.at }))
      .filter((x) => x.at)
      .map(({ a, at }) => (new Date(at!).getTime() - new Date(a.createdAt!).getTime()) / DAY);
    hiringReport = {
      overall: funnel(apps),
      timeToHire: hireDays.length ? Math.round(hireDays.reduce((s, d) => s + d, 0) / hireDays.length) : null,
      openVacancies: vacancies.filter((v) => v.status === "open").length,
      jobs: vacancies
        .filter((v) => v.status !== "draft")
        .map((v) => ({ id: String(v._id), title: v.title, status: v.status, openings: v.openings, ...funnel(apps.filter((a) => String(a.vacancyId) === String(v._id))) })),
    };
  }

  // ---- Performance: the cycle in progress (or, if none, the last one)
  let performanceReport = null;
  if (can.performance) {
    const cycle = (await ReviewCycle.findOne({ status: "open" }).sort({ createdAt: -1 }).lean()) ?? (await ReviewCycle.findOne().sort({ createdAt: -1 }).lean());
    if (cycle) {
      const reviews = await Review.find({ cycleId: cycle._id }).select("stage overall acknowledgement").lean();
      const rated = reviews.filter((r) => r.overall != null && ["acknowledge", "done"].includes(r.stage));
      performanceReport = {
        cycle: { id: String(cycle._id), name: cycle.name, status: cycle.status, dueOn: cycle.dueOn },
        total: reviews.length,
        done: reviews.filter((r) => r.stage === "done").length,
        average: rated.length ? Math.round((rated.reduce((s, r) => s + r.overall!, 0) / rated.length) * 10) / 10 : null,
        spread: [5, 4, 3, 2, 1].map((band) => ({ key: `${band} · ${ratingLabel(band)}`, n: rated.filter((r) => Math.round(r.overall!) === band).length })),
        disagreed: reviews.filter((r) => r.acknowledgement?.agreed === false).length,
      };
    }
  }

  // ---- Discipline: counts only, never names
  let disciplineReport = null;
  if (can.discipline) {
    const t = today(now);
    const cases = await DisciplinaryCase.find().select("stage outcome appeal category createdAt").lean();
    const live = cases.filter((c) => {
      const d = standingDecision(c as never);
      return d && WARNING_MONTHS[d] && c.outcome?.expiresOn && c.outcome.expiresOn >= t;
    });
    disciplineReport = {
      open: cases.filter((c) => c.stage !== "closed" && !(c.stage === "decided" && c.outcome?.appealBy && c.outcome.appealBy < t)).length,
      thisYear: cases.filter((c) => new Date(c.createdAt!) >= yearStart).length,
      warnings: count(live.map((c) => OUTCOME_LABELS[standingDecision(c as never)!])),
    };
  }

  // ---- Payroll: monthly basic pay by department
  let payrollReport = null;
  if (can.payroll) {
    const byDept = new Map<string, number>();
    for (const p of current) {
      const d = deptName.get(String(p.departmentId)) ?? "Unknown";
      byDept.set(d, (byDept.get(d) ?? 0) + (p.pay?.basicSalary ?? 0));
    }
    const total = [...byDept.values()].reduce((s, n) => s + n, 0);
    payrollReport = {
      total,
      average: current.length ? Math.round(total / current.length) : 0,
      byDepartment: [...byDept].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n),
    };
  }

  return { asOf: now, can, people: peopleReport, leave: leaveReport, hiring: hiringReport, performance: performanceReport, discipline: disciplineReport, payroll: payrollReport };
}

// ---------------------------------------------------------------------------
// CSV exports
// ---------------------------------------------------------------------------

export const EXPORTS = {
  headcount: { label: "Staff list", needs: "people" },
  leavers: { label: "Leavers, last 12 months", needs: "people" },
  leave: { label: "Approved leave this year", needs: "leave" },
  hiring: { label: "Applications", needs: "hiring" },
  payroll: { label: "Monthly basic pay", needs: "payroll" },
} as const;
export type ExportKind = keyof typeof EXPORTS;

/**
 * One cell of CSV. Quoted when needed, and anything a spreadsheet would run
 * as a formula (=, +, -, @) is prefixed with ' so an opened file can't execute it.
 */
export function csvCell(v: unknown) {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (rows: unknown[][]) => "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

/** The rows for one export, after the same access checks as the page. Logged in the audit trail. */
export async function exportReport(ctx: Ctx, kind: string, now = new Date()) {
  authorize(ctx, "report:read");
  if (!(kind in EXPORTS)) throw new ForbiddenError("No such report.");
  const k = kind as ExportKind;
  if (!reportAccess(ctx)[EXPORTS[k].needs]) throw new ForbiddenError();
  await connectDB();
  const depts = new Map((await Department.find().select("name").lean()).map((d) => [String(d._id), d.name]));
  const day = (d?: Date | string | null) => (d ? toISODate(new Date(d)) : "");
  let rows: unknown[][] = [];

  if (k === "headcount" || k === "payroll") {
    const people = await Employee.find({ status: { $ne: "separated" } }).sort({ staffNo: 1 }).lean<Stored[]>();
    rows = k === "headcount"
      ? [["Staff no.", "First name", "Last name", "Department", "Job title", "Grade", "Type", "Status", "Gender", "Started"],
        ...people.map((p) => [p.staffNo, p.firstName, p.lastName, depts.get(String(p.departmentId)), p.jobTitle, p.grade, p.employmentType, p.status, p.gender, day(p.hireDate)])]
      : [["Staff no.", "Name", "Department", "Grade", "Monthly basic (KES)"],
        ...people.map((p) => [p.staffNo, `${p.firstName} ${p.lastName}`, depts.get(String(p.departmentId)), p.grade, p.pay?.basicSalary ?? 0])];
  } else if (k === "leavers") {
    const since = new Date(now.getTime() - 365 * DAY);
    const people = await Employee.find({ status: "separated", separationDate: { $gt: since, $lte: now } }).sort({ separationDate: -1 }).lean<Stored[]>();
    const kinds = new Map((await Separation.find({ employeeId: { $in: people.map((p) => p._id) } }).select("employeeId kind").lean()).map((s) => [String(s.employeeId), SEPARATION_LABELS[s.kind] ?? s.kind]));
    rows = [["Staff no.", "Name", "Department", "Job title", "Started", "Left", "Reason"],
      ...people.map((p) => [p.staffNo, `${p.firstName} ${p.lastName}`, depts.get(String(p.departmentId)), p.jobTitle, day(p.hireDate), day(p.separationDate), kinds.get(String(p._id)) ?? "Recorded before Kilele"])];
  } else if (k === "leave") {
    const requests = await LeaveRequest.find({ year: now.getUTCFullYear(), "workflow.status": "approved" }).sort({ start: 1 }).lean();
    rows = [["Reference", "Employee", "Leave type", "From", "To", "Days"], ...requests.map((r) => [r.number, r.employeeName, r.typeName, r.start, r.end, r.days])];
  } else if (k === "hiring") {
    const [apps, vacancies] = await Promise.all([
      Application.find().select("number vacancyId candidate.name stage score createdAt").sort({ createdAt: -1 }).lean(),
      Vacancy.find().select("title").lean(),
    ]);
    const title = new Map(vacancies.map((v) => [String(v._id), v.title]));
    // Applicants' contact details stay out: the export is for counting, not contacting.
    rows = [["Reference", "Job", "Candidate", "Stage", "Screening score", "Applied"], ...apps.map((a) => [a.number, title.get(String(a.vacancyId)), a.candidate.name, a.stage, a.score, day(a.createdAt)])];
  }

  await record(ctx, { action: "report.export", entity: "report", entityId: k, summary: `Exported "${EXPORTS[k].label}" (${rows.length - 1} rows)` });
  return { filename: `kilele-${k}-${toISODate(now)}.csv`, csv: toCsv(rows), rows: rows.length - 1 };
}
