/**
 * HR reports against the seeded data: each reader gets only the sections
 * their access covers, the numbers add up, and downloads are safe to open in
 * a spreadsheet, logged, and leave out contact details. kilele_hr_test only.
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
import { ctxForUser, type Ctx } from "@/server/context";
import { ForbiddenError } from "@/server/errors";
import { csvCell, exportReport, hrReports, toCsv } from "@/server/services/reports";

const NOW = new Date("2026-11-04T09:00:00+03:00");
const as = async (first: string): Promise<Ctx> => {
  const e = await Employee.findOne({ firstName: first }).lean();
  return ctxForUser((await User.findOne({ employeeId: e!._id }).lean())!, "test");
};
const peter = async () => ctxForUser((await User.findOne({ email: "peter.kamau@audit.kilele.co.ke" }).lean())!, "test");

before(connectDB);
after(() => mongoose.disconnect());

test("each reader gets only the sections their access covers", async () => {
  const grace = await hrReports(await as("Grace"), NOW);
  assert.ok(grace.people && grace.leave && grace.hiring && grace.performance && grace.discipline && grace.payroll, "HR Manager: everything");

  const kevin = await hrReports(await as("Kevin"), NOW);
  assert.ok(kevin.people && kevin.leave && kevin.hiring && kevin.performance && kevin.discipline);
  assert.equal(kevin.payroll, null, "HR Officer: no salaries");

  const auditor = await hrReports(await peter(), NOW);
  assert.ok(auditor.people && auditor.leave);
  assert.equal(auditor.hiring, null);
  assert.equal(auditor.performance, null);
  assert.equal(auditor.discipline, null);
  assert.equal(auditor.payroll, null, "the auditor never sees pay");

  await assert.rejects(hrReports(await as("Mercy"), NOW), ForbiddenError, "employees");
  await assert.rejects(hrReports(await as("Faith"), NOW), ForbiddenError, "the recruiter's role has no reports");
});

test("the numbers add up", async () => {
  const r = await hrReports(await as("Grace"), NOW);
  const current = await Employee.countDocuments({ status: { $ne: "separated" } });
  assert.equal(r.people!.headcount, current);
  assert.equal(r.people!.byDepartment.reduce((s, d) => s + d.n, 0), current, "departments add up to the headcount");
  assert.equal(r.people!.byGender.reduce((s, d) => s + d.n, 0), current);
  assert.equal(r.people!.months.length, 12);
  assert.equal(r.people!.months.at(-1)!.key, "2026-11", "ends with this month");
  assert.equal(r.people!.leaveReasons.reduce((s, d) => s + d.n, 0), r.people!.leavers12);

  const f = r.hiring!.overall;
  assert.ok(f.applied >= f.shortlisted && f.shortlisted >= f.interview && f.interview >= f.offer && f.offer >= f.hired, "a funnel only narrows");
  assert.ok(f.applied > 0);
  assert.equal(r.leave!.byType.reduce((s, t) => s + t.days, 0), r.leave!.days);

  const pay = (await Employee.find({ status: { $ne: "separated" } }).select("pay.basicSalary").lean()).reduce((s, e) => s + (e.pay?.basicSalary ?? 0), 0);
  assert.equal(r.payroll!.total, pay);
  assert.equal(r.performance!.cycle.name, "2026 Annual review");
});

test("downloads: access-checked, logged, no applicant contact details", async () => {
  const grace = await as("Grace");
  const staff = await exportReport(grace, "headcount", NOW);
  assert.equal(staff.rows, await Employee.countDocuments({ status: { $ne: "separated" } }));
  assert.ok(staff.csv.startsWith("﻿Staff no.,First name"), "a BOM so Excel reads the Kenyan names right, then the headings");
  assert.match(staff.filename, /^kilele-headcount-2026-11-0\d\.csv$/);

  const hiring = await exportReport(grace, "hiring", NOW);
  assert.ok(!hiring.csv.includes("@") && !hiring.csv.includes("0722"), "no applicant emails or phone numbers");

  await assert.rejects(exportReport(await as("Kevin"), "payroll", NOW), ForbiddenError, "no pay without pay access");
  await assert.rejects(exportReport(await peter(), "hiring", NOW), ForbiddenError);
  await assert.rejects(exportReport(grace, "everything", NOW), ForbiddenError, "unknown report");
  assert.ok(await AuditLog.exists({ action: "report.export", entityId: "headcount" }));
});

test("CSV cells: quoted when needed, and never run as a spreadsheet formula", () => {
  assert.equal(csvCell("Njeri, Mercy"), '"Njeri, Mercy"');
  assert.equal(csvCell('He said "hi"'), '"He said ""hi"""');
  assert.equal(csvCell("=HYPERLINK(\"http://x\")"), `"'=HYPERLINK(""http://x"")"`);
  assert.equal(csvCell("+254712345678"), "'+254712345678");
  assert.equal(csvCell(-5), "'-5");
  assert.equal(csvCell(null), "");
  assert.equal(toCsv([["a", 1], ["b", 2]]), "﻿a,1\r\nb,2\r\n");
});
