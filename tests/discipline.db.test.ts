/**
 * Disciplinary cases against the seeded data: who can open and read a case,
 * the fair-procedure steps in order, appeals heard by someone else, warnings
 * that lapse, and emails that give nothing away. Runs in kilele_hr_test only.
 *
 *   npm run test:db
 */
import "./testDbSetup";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { connectDB } from "@/lib/db";
import { User } from "@/server/models/User";
import { Employee } from "@/server/models/Employee";
import { AuditLog } from "@/server/models/AuditLog";
import { Email } from "@/server/models/Email";
import { DisciplinaryCase } from "@/server/models/Discipline";
import { ctxForUser, type Ctx } from "@/server/context";
import { AppError, ForbiddenError } from "@/server/errors";
import {
  activeWarnings, decideAppeal, decideCase, getCase, lodgeAppeal, openCase, respondToCase, scheduleHearing, setCompanion,
} from "@/server/services/discipline";

const NOW = new Date("2026-11-04T09:00:00+03:00");
const later = (days: number, hour = 9) => new Date(Date.parse(`2026-11-04T${String(hour).padStart(2, "0")}:00:00+03:00`) + days * 86_400_000);
const as = async (first: string): Promise<Ctx> => {
  const e = await Employee.findOne({ firstName: first }).lean();
  return ctxForUser((await User.findOne({ employeeId: e!._id }).lean())!, "test");
};
const idOf = async (first: string) => String((await Employee.findOne({ firstName: first }).select("_id").lean())!._id);
const caseOf = async (first: string) => String((await DisciplinaryCase.findOne({ employeeId: await idOf(first) }).sort({ createdAt: -1 }).lean())!._id);
const peter = async () => ctxForUser((await User.findOne({ email: "peter.kamau@audit.kilele.co.ke" }).lean())!, "test");
const allegation = "On 3 November 2026 you left the server room unlocked overnight after a deployment.";

before(connectDB);
after(() => mongoose.disconnect());

test("only HR opens cases, never about themselves, and only about current staff", async () => {
  const base = { category: "policy_breach", incidentDate: "2026-11-03", allegation };
  await assert.rejects(openCase(await as("David"), { ...base, employeeId: await idOf("Ian") }, NOW), ForbiddenError);
  await assert.rejects(openCase(await as("Grace"), { ...base, employeeId: await idOf("Grace") }, NOW), /about yourself/);
  await assert.rejects(openCase(await as("Grace"), { ...base, employeeId: await idOf("Paul") }, NOW), /current employee/);
  await assert.rejects(openCase(await as("Grace"), { ...base, employeeId: await idOf("Ian"), incidentDate: "2026-11-20" }, NOW), /future/);
  await assert.rejects(openCase(await as("Grace"), { ...base, employeeId: await idOf("Ian"), allegation: "Too short." }, NOW), /at least 30/);
});

test("who can read a case: the employee (without HR's notes), HR, the panel; nobody else", async () => {
  const john = await caseOf("John");
  const own = await getCase(await as("John"), john, NOW);
  assert.equal(own.role, "employee");
  assert.equal(own.c.evidence, "", "HR's evidence notes aren't shown to the employee");
  assert.equal((await getCase(await as("Kevin"), john, NOW)).role, "viewer", "HR Officer reads (discipline:read@all)");
  assert.ok((await getCase(await as("Kevin"), john, NOW)).c.evidence.length > 0);
  await assert.rejects(getCase(await as("Mercy"), john, NOW), ForbiddenError, "a colleague");
  await assert.rejects(getCase(await peter(), john, NOW), ForbiddenError, "the auditor");
  await assert.rejects(getCase(await as("Joseph"), john, NOW), ForbiddenError, "his line manager isn't on the panel");
  assert.equal((await getCase(await as("Lucy"), await caseOf("Alex"), NOW)).role, "panel", "Lucy sat on Alex's panel");
});

test("the fair procedure, step by step, with an appeal heard by someone else", async () => {
  const grace = await as("Grace");
  const ian = await as("Ian");
  const id = await openCase(grace, { employeeId: await idOf("Ian"), category: "policy_breach", incidentDate: "2026-11-03", allegation, respondDays: "7" }, NOW);

  // No hearing before the reply (or the deadline).
  await assert.rejects(scheduleHearing(grace, id, { date: "2026-11-12", time: "10:00", where: "HR room", panelIds: [await idOf("Grace")] }, NOW), /Wait for their reply/);
  await assert.rejects(respondToCase(await as("Mercy"), id, { text: "This is not my case to answer at all." }, NOW), ForbiddenError);
  await respondToCase(ian, id, { text: "I locked it but the latch is faulty; I reported it to facilities in October." }, later(1));

  await assert.rejects(scheduleHearing(grace, id, { date: "2026-11-12", time: "10:00", where: "HR room", panelIds: [await idOf("Ian")] }, later(1)), /own panel/);
  await scheduleHearing(grace, id, { date: "2026-11-12", time: "10:00", where: "HR room", panelIds: [await idOf("Grace"), await idOf("David")] }, later(1));
  await setCompanion(ian, id, { companion: "Naomi Wairimu (colleague)" }, later(2));
  assert.equal((await getCase(await as("David"), id, later(2))).role, "panel");

  const decision = { notes: "Ian attended with Naomi. Facilities confirmed his October report about the latch.", decision: "written_warning", reason: "The room was left open, but the faulty latch had been reported. A written warning." };
  await assert.rejects(decideCase(grace, id, decision, later(7)), /hasn't happened yet/);
  await assert.rejects(decideCase(grace, id, { ...decision, decision: "suspension" }, later(8, 12)), /How many days/);
  await decideCase(grace, id, decision, later(8, 12)); // 12 November, after the 10:00 hearing
  let c = (await DisciplinaryCase.findById(id).lean())!;
  assert.equal(c.outcome!.appealBy, "2026-11-26", "14 days to appeal");
  assert.equal(c.outcome!.expiresOn, "2027-05-12", "a written warning lasts 6 months");

  await lodgeAppeal(ian, id, { grounds: "I had reported the latch and followed the process; a warning isn't fair for a fault I flagged." }, later(10));
  await assert.rejects(decideAppeal(grace, id, { result: "overturned", reason: "Changing my own decision is not allowed here." }, later(11)), /someone else must hear the appeal/);
  const brian = await as("Brian"); // Super Admin
  await assert.rejects(decideAppeal(brian, id, { result: "reduced", newDecision: "final_warning", reason: "A heavier outcome is not a reduction at all." }, later(11)), /lighter than/);
  await decideAppeal(brian, id, { result: "reduced", newDecision: "verbal_warning", reason: "He reported the fault in advance. A verbal warning is enough." }, later(11));
  c = (await DisciplinaryCase.findById(id).lean())!;
  assert.equal(c.stage, "closed");
  assert.equal(c.outcome!.expiresOn, "2027-02-12", "the lighter warning's own 3 months, from the first decision");

  const warnings = await activeWarnings(grace, await idOf("Ian"), later(12));
  assert.deepEqual(warnings!.map((w) => w.decision), ["Verbal warning"]);
  assert.equal(await activeWarnings(await as("Mercy"), await idOf("Ian"), later(12)), null, "colleagues don't see warnings");
  assert.equal((await activeWarnings(grace, await idOf("Ian"), new Date("2027-03-01T09:00:00+03:00")))!.length, 0, "lapsed");
});

test("seeded cases: a passed appeal window closes; an appeal can't go to the first decision-maker", async () => {
  const alex = await caseOf("Alex");
  const view = await getCase(await as("Alex"), alex, NOW);
  assert.equal(view.status, "closed", "decided on 7 October, appeal window ended 21 October");
  await assert.rejects(lodgeAppeal(await as("Alex"), alex, { grounds: "Trying to appeal well after the window closed." }, NOW), /time to appeal has passed/);
  assert.equal((await activeWarnings(await as("Alex"), await idOf("Alex"), NOW))![0].decision, "Written warning", "he sees his own warning");

  const agnes = await getCase(await as("Grace"), await caseOf("Agnes"), NOW);
  assert.equal(agnes.status, "appeal");
  assert.equal(agnes.can.decideAppeal, false);
  assert.equal(agnes.can.appealConflict, true, "Grace decided it, so she's told someone else must");
  assert.equal((await getCase(await as("Brian"), await caseOf("Agnes"), NOW)).can.decideAppeal, true);
});

test("emails and the audit log say as little as possible", async () => {
  const letter = await Email.findOne({ kind: "discipline.opened" }).sort({ createdAt: -1 }).lean();
  assert.ok(letter);
  assert.ok(!/disciplin/i.test(letter.subject) && !/disciplin/i.test(letter.text), "nothing in the inbox says 'disciplinary'");
  assert.ok(!letter.text.includes("server room") && !letter.text.includes("Gate log"), "no allegation or evidence in the email");
  const opened = await AuditLog.find({ action: "discipline.case.open" }).lean();
  assert.ok(opened.length >= 3);
  assert.ok(opened.every((e) => !e.summary.includes("server room") && !e.summary.includes("absent")), "no allegations in the audit log");
  await assert.rejects(respondToCase(await as("Alex"), await caseOf("Alex"), { text: "A reply long after the case was closed." }, NOW), AppError);
});
