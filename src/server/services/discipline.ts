import { Types } from "mongoose";
import { z } from "zod";
import { connectDB } from "@/lib/db";
import { toISODate } from "@/lib/leaveDays";
import { Employee, type EmployeeRecord } from "../models/Employee";
import { nextNumber } from "../models/Counter";
import { CATEGORIES, DisciplinaryCase, OUTCOMES, type CaseDoc, type CaseStage, type Outcome } from "../models/Discipline";
import { authorize, can, has, scopeFilter } from "../authz";
import { record } from "../audit";
import { AppError, ForbiddenError, NotFoundError } from "../errors";
import type { Ctx } from "../context";
import { onCaseStep } from "../email/notify";

/**
 * Who may do what with a case:
 *   discipline:manage  opens cases, schedules hearings, decides outcomes and appeals
 *   discipline:read    reads cases in scope (HR)
 *   the employee       reads their own case (not HR's evidence notes), replies, names a companion, appeals
 *   the panel          reads the cases they're hearing
 * An appeal is always decided by someone other than the person who made the first decision.
 */

export const RESPONSE_DAYS = 7;
export const APPEAL_DAYS = 14;
/** How long a warning stays on file. */
export const WARNING_MONTHS: Partial<Record<Outcome, number>> = { verbal_warning: 3, written_warning: 6, final_warning: 12 };

export const CATEGORY_LABELS: Record<(typeof CATEGORIES)[number], string> = {
  absence: "Absence without leave",
  lateness: "Repeated lateness",
  misconduct: "Misconduct",
  gross_misconduct: "Gross misconduct",
  performance: "Poor performance",
  policy_breach: "Breach of policy",
  other: "Other",
};

export const OUTCOME_LABELS: Record<Outcome, string> = {
  no_action: "No action",
  verbal_warning: "Verbal warning",
  written_warning: "Written warning",
  final_warning: "Final written warning",
  suspension: "Suspension",
  dismissal: "Dismissal",
};

const today = (now = new Date()) => toISODate(new Date(now.getTime() + 3 * 3_600_000)); // Nairobi
const addDays = (iso: string, n: number) => toISODate(new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000));
function addMonths(iso: string, n: number) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return toISODate(d);
}
const isoDate = (msg: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, msg);
const objectId = z.string().refine((s) => Types.ObjectId.isValid(s), "Pick one from the list.");
type Stored = EmployeeRecord & { _id: Types.ObjectId };

/** The decision that stands after any appeal. */
export function standingDecision(c: Pick<CaseDoc, "outcome" | "appeal">): Outcome | null {
  if (c.appeal?.result === "overturned") return "no_action";
  if (c.appeal?.result === "reduced") return c.appeal.newDecision as Outcome;
  return (c.outcome?.decision as Outcome) ?? null;
}

/** "decided" quietly becomes closed once the appeal window has passed. */
export function caseStatus(c: Pick<CaseDoc, "stage" | "outcome">, now = new Date()): CaseStage {
  if (c.stage === "decided" && c.outcome?.appealBy && c.outcome.appealBy < today(now)) return "closed";
  return c.stage as CaseStage;
}

export const STATUS_LABELS: Record<CaseStage, string> = {
  response: "Waiting for a reply",
  hearing: "Hearing",
  decided: "Decided: open to appeal",
  appeal: "Under appeal",
  closed: "Closed",
};

// ---------------------------------------------------------------------------
// Opening a case: the show-cause letter
// ---------------------------------------------------------------------------

const OpenInput = z.object({
  employeeId: objectId,
  category: z.enum(CATEGORIES, { message: "Choose what kind of matter this is." }),
  incidentDate: isoDate("When did it happen?"),
  allegation: z.string().trim().min(30, "Describe what happened, factually (at least 30 characters).").max(3000),
  evidence: z.string().trim().max(5000).default(""),
  respondDays: z.coerce.number().int().min(3, "Give them at least 3 days to reply.").max(21, "21 days at most.").default(RESPONSE_DAYS),
});

export async function openCase(ctx: Ctx, input: unknown, now = new Date()) {
  authorize(ctx, "discipline:manage");
  const data = OpenInput.parse(input);
  if (data.incidentDate > today(now)) throw new AppError("The incident date is in the future.");
  if (data.employeeId === ctx.employee?.id) throw new AppError("You can't open a case about yourself.");
  await connectDB();
  const e = await Employee.findById(data.employeeId).lean<Stored>();
  if (!e || e.status === "separated") throw new AppError("Choose a current employee.");

  const year = now.getUTCFullYear();
  const number = `DC-${year}-${String(await nextNumber(`dc-${year}`)).padStart(4, "0")}`;
  const name = `${e.firstName} ${e.lastName}`;
  const c = await DisciplinaryCase.create({
    number, employeeId: e._id, employeeName: name, jobTitle: e.jobTitle, departmentId: e.departmentId, managerPath: e.managerPath,
    category: data.category, incidentDate: data.incidentDate, allegation: data.allegation, evidence: data.evidence,
    openedById: ctx.userId, openedByName: ctx.name,
    stage: "response",
    showCause: { issuedAt: now, respondBy: addDays(today(now), data.respondDays) },
    history: [{ stage: "response", at: now, byName: ctx.name, note: `Show-cause letter issued: reply within ${data.respondDays} days` }],
  });
  // Kept short on purpose: the audit log is read more widely than case files.
  await record(ctx, { action: "discipline.case.open", entity: "disciplinaryCase", entityId: String(c._id), summary: `Opened case ${number} (${name}) and issued a show-cause letter` });
  await onCaseStep(c, "opened");
  return String(c._id);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const CASE_SCOPE = { id: "employeeId", departmentId: "departmentId", managerPath: "managerPath" };

function roleIn(ctx: Ctx, c: Pick<CaseDoc, "employeeId" | "departmentId" | "managerPath" | "hearing">) {
  const me = ctx.employee?.id;
  if (me && String(c.employeeId) === me) return "employee" as const;
  if (has(ctx, "discipline:manage")) return "hr" as const;
  if (me && c.hearing?.panel?.some((p) => String(p.employeeId) === me)) return "panel" as const;
  if (can(ctx, "discipline:read", { _id: c.employeeId, departmentId: c.departmentId, managerPath: c.managerPath })) return "viewer" as const;
  return null;
}

export async function listCases(ctx: Ctx, now = new Date()) {
  await connectDB();
  const me = ctx.employee ? new Types.ObjectId(ctx.employee.id) : null;
  const scope = has(ctx, "discipline:manage") ? {} : scopeFilter(ctx, "discipline:read", CASE_SCOPE);
  const or: Record<string, unknown>[] = [];
  if (scope) or.push(scope);
  if (me) or.push({ "hearing.panel.employeeId": me });
  const [all, mine] = await Promise.all([
    or.length ? DisciplinaryCase.find({ $or: or, ...(me && { employeeId: { $ne: me } }) }).sort({ updatedAt: -1 }).lean<CaseDoc[]>() : [],
    me ? DisciplinaryCase.find({ employeeId: me }).sort({ createdAt: -1 }).lean<CaseDoc[]>() : [],
  ]);
  const row = (c: CaseDoc) => {
    const status = caseStatus(c, now);
    return {
      id: String(c._id), number: c.number, employeeName: c.employeeName, jobTitle: c.jobTitle,
      category: CATEGORY_LABELS[c.category as keyof typeof CATEGORY_LABELS], status, statusLabel: STATUS_LABELS[status],
      decision: standingDecision(c), openedAt: c.showCause.issuedAt,
      hearingAt: c.stage === "hearing" ? c.hearing?.at ?? null : null,
      replyLate: status === "response" && c.showCause.respondBy! < today(now),
    };
  };
  return { cases: all.map(row), mine: mine.map(row), canOpen: has(ctx, "discipline:manage") };
}

export async function getCase(ctx: Ctx, id: string, now = new Date()) {
  if (!Types.ObjectId.isValid(id)) throw new NotFoundError("Case");
  await connectDB();
  const c = await DisciplinaryCase.findById(id).lean<CaseDoc>();
  if (!c) throw new NotFoundError("Case");
  const role = roleIn(ctx, c);
  if (!role) throw new ForbiddenError();
  const status = caseStatus(c, now);
  const t = today(now);
  const hearingHeld = !!c.hearing?.at && new Date(c.hearing.at) <= now;
  const hr = role === "hr";
  return {
    role,
    status,
    statusLabel: STATUS_LABELS[status],
    c: {
      id: String(c._id), number: c.number, employeeId: String(c.employeeId), employeeName: c.employeeName, jobTitle: c.jobTitle,
      category: CATEGORY_LABELS[c.category as keyof typeof CATEGORY_LABELS], incidentDate: c.incidentDate, allegation: c.allegation,
      // HR's evidence notes are for HR and the panel, not the letter.
      evidence: role === "employee" ? "" : c.evidence,
      openedByName: c.openedByName, showCause: c.showCause, response: c.response,
      hearing: c.hearing ? { ...c.hearing, notes: role === "employee" && !c.outcome ? "" : c.hearing.notes } : null,
      outcome: c.outcome, appeal: c.appeal, standing: standingDecision(c),
      history: c.history,
    },
    can: {
      respond: role === "employee" && c.stage === "response",
      schedule: hr && (c.stage === "hearing" || (c.stage === "response" && c.showCause.respondBy! < t)),
      waitingForReply: hr && c.stage === "response" && c.showCause.respondBy! >= t,
      companion: role === "employee" && c.stage === "hearing" && !!c.hearing?.at && !hearingHeld,
      decide: hr && c.stage === "hearing" && hearingHeld,
      appeal: role === "employee" && status === "decided",
      decideAppeal: hr && c.stage === "appeal" && c.outcome?.decidedById !== ctx.userId,
      appealConflict: hr && c.stage === "appeal" && c.outcome?.decidedById === ctx.userId,
      startTermination: hr && standingDecision(c) === "dismissal" && status === "closed",
    },
  };
}

// ---------------------------------------------------------------------------
// The steps
// ---------------------------------------------------------------------------

async function load(id: string) {
  if (!Types.ObjectId.isValid(id)) throw new NotFoundError("Case");
  await connectDB();
  const c = await DisciplinaryCase.findById(id);
  if (!c) throw new NotFoundError("Case");
  return c;
}
const isEmployee = (ctx: Ctx, c: { employeeId: unknown }) => !!ctx.employee && String(c.employeeId) === ctx.employee.id;

export async function respondToCase(ctx: Ctx, id: string, input: unknown, now = new Date()) {
  const { text } = z.object({ text: z.string().trim().min(20, "Write your reply (at least 20 characters).").max(5000) }).parse(input);
  const c = await load(id);
  if (!isEmployee(ctx, c)) throw new ForbiddenError("Only the employee can reply to their letter.");
  if (c.stage !== "response") throw new AppError("This case has moved on. Reload the page.");
  c.response = { text, at: now };
  c.stage = "hearing";
  c.history.push({ stage: "hearing", at: now, byName: ctx.name, note: "Written reply received" });
  await c.save();
  await record(ctx, { action: "discipline.case.respond", entity: "disciplinaryCase", entityId: id, summary: `${c.employeeName} replied to case ${c.number}` });
  await onCaseStep(c, "response");
}

const HearingInput = z
  .object({
    date: isoDate("Choose a date."),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose a time."),
    where: z.string().trim().min(2, "Say where (room or video link).").max(200),
    panelIds: z.array(objectId).min(1, "Pick at least one person to sit on the panel.").max(3, "Three people at most."),
  })
  .transform(({ date, time, ...rest }) => ({ ...rest, at: new Date(`${date}T${time}:00+03:00`) }));

export async function scheduleHearing(ctx: Ctx, id: string, input: unknown, now = new Date()) {
  authorize(ctx, "discipline:manage");
  const data = HearingInput.parse(input);
  if (data.at <= now) throw new AppError("The hearing must be in the future.");
  const c = await load(id);
  const replyDue = c.stage === "response" && c.showCause!.respondBy! < today(now);
  if (c.stage !== "hearing" && !replyDue) {
    throw new AppError(c.stage === "response" ? `Wait for their reply: they have until ${c.showCause!.respondBy}.` : "This case is past the hearing.");
  }
  const panel = [];
  for (const pid of [...new Set(data.panelIds)]) {
    if (pid === String(c.employeeId)) throw new AppError("The employee can't sit on their own panel.");
    const p = await Employee.findById(pid).lean<Stored>();
    if (!p || p.status === "separated") throw new AppError("Every panel member must be a current employee.");
    panel.push({ employeeId: p._id, name: `${p.firstName} ${p.lastName}` });
  }
  const again = !!c.hearing?.at;
  c.set("hearing", { at: data.at, where: data.where, panel, companion: c.hearing?.companion ?? "", notes: "", scheduledByName: ctx.name });
  if (c.stage === "response") {
    c.history.push({ stage: "hearing", at: now, byName: ctx.name, note: "No reply by the deadline: going ahead to a hearing" });
    c.stage = "hearing";
  }
  const when = new Intl.DateTimeFormat("en-KE", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Nairobi" }).format(data.at);
  c.history.push({ stage: "hearing", at: now, byName: ctx.name, note: `Hearing ${again ? "moved to" : "set for"} ${when}` });
  await c.save();
  await record(ctx, { action: "discipline.case.hearing", entity: "disciplinaryCase", entityId: id, summary: `${again ? "Rescheduled" : "Scheduled"} the hearing for case ${c.number}` });
  await onCaseStep(c, "hearing");
}

export async function setCompanion(ctx: Ctx, id: string, input: unknown, now = new Date()) {
  const { companion } = z.object({ companion: z.string().trim().min(3, "Give their name and role, e.g. Ruth Nyambura (colleague).").max(120) }).parse(input);
  const c = await load(id);
  if (!isEmployee(ctx, c)) throw new ForbiddenError();
  if (c.stage !== "hearing" || !c.hearing?.at || new Date(c.hearing.at) <= now) throw new AppError("You can name a companion until the hearing starts.");
  c.hearing.companion = companion;
  c.history.push({ stage: "hearing", at: now, byName: ctx.name, note: `Will bring ${companion}` });
  await c.save();
  await record(ctx, { action: "discipline.case.companion", entity: "disciplinaryCase", entityId: id, summary: `${c.employeeName} named a companion for case ${c.number}` });
}

const DecideInput = z
  .object({
    notes: z.string().trim().min(20, "Record what was said at the hearing (at least 20 characters).").max(8000),
    decision: z.enum(OUTCOMES, { message: "Choose an outcome." }),
    reason: z.string().trim().min(20, "Explain the decision (at least 20 characters).").max(3000),
    suspensionDays: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().int().min(1).max(30).optional()),
  })
  .refine((d) => d.decision !== "suspension" || d.suspensionDays, { path: ["suspensionDays"], message: "How many days (1 to 30)?" });

export async function decideCase(ctx: Ctx, id: string, input: unknown, now = new Date()) {
  authorize(ctx, "discipline:manage");
  const data = DecideInput.parse(input);
  const c = await load(id);
  if (c.stage !== "hearing" || !c.hearing?.at) throw new AppError("Hold the hearing before deciding.");
  if (new Date(c.hearing.at) > now) throw new AppError("The hearing hasn't happened yet.");
  if (isEmployee(ctx, c)) throw new ForbiddenError();
  const t = today(now);
  const months = WARNING_MONTHS[data.decision];
  c.hearing.notes = data.notes;
  c.outcome = {
    decision: data.decision, reason: data.reason, suspensionDays: data.decision === "suspension" ? data.suspensionDays : undefined,
    expiresOn: months ? addMonths(t, months) : undefined,
    decidedById: ctx.userId, decidedByName: ctx.name, decidedAt: now,
    appealBy: data.decision === "no_action" ? undefined : addDays(t, APPEAL_DAYS),
  };
  c.stage = data.decision === "no_action" ? "closed" : "decided";
  c.history.push({ stage: c.stage, at: now, byName: ctx.name, note: `Decision: ${OUTCOME_LABELS[data.decision].toLowerCase()}${data.decision === "no_action" ? "; case closed" : `; appeal open for ${APPEAL_DAYS} days`}` });
  await c.save();
  await record(ctx, { action: "discipline.case.decide", entity: "disciplinaryCase", entityId: id, summary: `Recorded the outcome of case ${c.number} (${c.employeeName})` });
  await onCaseStep(c, "outcome");
}

export async function lodgeAppeal(ctx: Ctx, id: string, input: unknown, now = new Date()) {
  const { grounds } = z.object({ grounds: z.string().trim().min(20, "Say why the decision is wrong (at least 20 characters).").max(5000) }).parse(input);
  const c = await load(id);
  if (!isEmployee(ctx, c)) throw new ForbiddenError("Only the employee can appeal.");
  if (caseStatus(c, now) !== "decided") throw new AppError(c.stage === "decided" ? "The time to appeal has passed." : "There's nothing to appeal.");
  c.appeal = { grounds, at: now };
  c.stage = "appeal";
  c.history.push({ stage: "appeal", at: now, byName: ctx.name, note: "Appeal lodged" });
  await c.save();
  await record(ctx, { action: "discipline.case.appeal", entity: "disciplinaryCase", entityId: id, summary: `${c.employeeName} appealed case ${c.number}` });
  await onCaseStep(c, "appeal");
}

const SEVERITY = (o: Outcome) => OUTCOMES.indexOf(o);
const AppealDecisionInput = z
  .object({
    result: z.enum(["upheld", "reduced", "overturned"], { message: "Choose a result." }),
    newDecision: z.preprocess((v) => (v === "" ? undefined : v), z.enum(OUTCOMES).optional()),
    reason: z.string().trim().min(20, "Explain the appeal decision (at least 20 characters).").max(3000),
  })
  .refine((a) => a.result !== "reduced" || a.newDecision, { path: ["newDecision"], message: "Choose the lighter outcome." });

export async function decideAppeal(ctx: Ctx, id: string, input: unknown, now = new Date()) {
  authorize(ctx, "discipline:manage");
  const data = AppealDecisionInput.parse(input);
  const c = await load(id);
  if (c.stage !== "appeal") throw new AppError("There's no appeal waiting on this case.");
  if (c.outcome?.decidedById === ctx.userId) throw new ForbiddenError(`${c.outcome.decidedByName} made the first decision, so someone else must hear the appeal.`);
  const first = c.outcome!.decision as Outcome;
  if (data.result === "reduced" && (data.newDecision === "no_action" || SEVERITY(data.newDecision!) >= SEVERITY(first))) {
    throw new AppError(`Choose an outcome lighter than ${OUTCOME_LABELS[first].toLowerCase()} (or overturn it).`);
  }
  c.appeal = { ...c.appeal!, result: data.result, newDecision: data.result === "reduced" ? data.newDecision : undefined, reason: data.reason, decidedByName: ctx.name, decidedAt: now };
  // A reduced warning keeps the lighter warning's own expiry, counted from the first decision.
  if (data.result === "reduced") {
    const months = WARNING_MONTHS[data.newDecision!];
    c.outcome!.expiresOn = months ? addMonths(toISODate(c.outcome!.decidedAt!), months) : undefined;
  }
  c.stage = "closed";
  const label = data.result === "reduced" ? `reduced to ${OUTCOME_LABELS[data.newDecision!].toLowerCase()}` : data.result;
  c.history.push({ stage: "closed", at: now, byName: ctx.name, note: `Appeal ${label}; case closed` });
  await c.save();
  await record(ctx, { action: "discipline.case.appealDecided", entity: "disciplinaryCase", entityId: id, summary: `Decided the appeal on case ${c.number}` });
  await onCaseStep(c, "appealDecided");
}

// ---------------------------------------------------------------------------
// Warnings on file, and what's waiting
// ---------------------------------------------------------------------------

/** Live warnings for one employee, or null when this person may not see them. */
export async function activeWarnings(ctx: Ctx, employeeId: string, now = new Date()) {
  if (!Types.ObjectId.isValid(employeeId)) return null;
  await connectDB();
  const employee = await Employee.findById(employeeId).select("departmentId managerPath").lean<Stored>();
  if (!employee) return null;
  const own = ctx.employee?.id === employeeId;
  if (!own && !has(ctx, "discipline:manage") && !can(ctx, "discipline:read", employee)) return null;
  const t = today(now);
  const cases = await DisciplinaryCase.find({ employeeId: String(employee._id), outcome: { $ne: null } }).lean<CaseDoc[]>();
  return cases
    .map((c) => ({ c, d: standingDecision(c) }))
    .filter(({ c, d }) => d && WARNING_MONTHS[d] && c.outcome?.expiresOn && c.outcome.expiresOn >= t)
    .map(({ c, d }) => ({ id: String(c._id), number: c.number, decision: OUTCOME_LABELS[d!], expiresOn: c.outcome!.expiresOn!, underAppeal: c.stage === "appeal" }));
}

/** Cases waiting on this person: their own to reply to or appeal, or hearings they sit on. For the menu badge. */
export async function disciplineWaiting(ctx: Ctx, now = new Date()) {
  if (!ctx.employee) return { mine: 0, show: false };
  await connectDB();
  const me = new Types.ObjectId(ctx.employee.id);
  const [own, panel] = await Promise.all([
    DisciplinaryCase.find({ employeeId: me, stage: { $ne: "closed" } }).select("stage outcome hearing").lean<CaseDoc[]>(),
    DisciplinaryCase.countDocuments({ "hearing.panel.employeeId": me, stage: "hearing", "hearing.at": { $gte: now } }),
  ]);
  const turn = own.filter((c) => c.stage === "response" || (c.stage === "hearing" && c.hearing?.at && new Date(c.hearing.at) > now && !c.hearing.companion) || caseStatus(c, now) === "decided").length;
  return { mine: turn + panel, show: own.length > 0 || panel > 0 };
}

/**
 * People HR can choose from, all current employees. For a new case: anyone but yourself.
 * For a hearing panel (`forPanel`: the case's employee): anyone but that employee, yourself included.
 */
export async function peopleToChoose(ctx: Ctx, forPanel?: string) {
  authorize(ctx, "discipline:manage");
  await connectDB();
  const people = await Employee.find({ status: { $ne: "separated" } }).select("firstName lastName jobTitle").sort({ firstName: 1 }).lean<Stored[]>();
  return people
    .filter((p) => (forPanel ? String(p._id) !== forPanel : String(p._id) !== ctx.employee?.id))
    .map((p) => ({ id: String(p._id), name: `${p.firstName} ${p.lastName}`, label: `${p.firstName} ${p.lastName} · ${p.jobTitle}` }));
}
