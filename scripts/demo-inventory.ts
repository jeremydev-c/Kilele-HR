/**
 * Read-only health check of a database's demo data: how many of each record,
 * whether every one-click demo login works, and whether the audit chain is
 * intact. Prints counts and dates only, never personal data.
 *
 *   npx tsx --env-file=.env.local scripts/demo-inventory.ts
 */
import mongoose from "mongoose";
import { connectDB } from "@/lib/db";
import { User } from "@/server/models/User";
import { Employee } from "@/server/models/Employee";
import { Role } from "@/server/models/Role";
import { Department } from "@/server/models/Department";
import { LeaveRequest, LeaveType } from "@/server/models/Leave";
import { Application, Requisition, Vacancy } from "@/server/models/Recruitment";
import { Movement } from "@/server/models/Movement";
import { Separation } from "@/server/models/Separation";
import { Announcement } from "@/server/models/Announcement";
import { ReviewCycle, Review } from "@/server/models/Performance";
import { DisciplinaryCase } from "@/server/models/Discipline";
import { AuditLog } from "@/server/models/AuditLog";
import { Email } from "@/server/models/Email";
import { verifyChain } from "@/server/audit";
import { DEMO_ACCOUNTS } from "@/lib/demoAccounts";
import { ctxForUser } from "@/server/context";

(async () => {
  await connectDB();
  const n = async (label: string, p: Promise<number>) => console.log(label.padEnd(28), await p);
  console.log("Database:", mongoose.connection.name);
  await n("Roles", Role.countDocuments());
  await n("Departments", Department.countDocuments());
  await n("Employees (current)", Employee.countDocuments({ status: { $ne: "separated" } }));
  await n("Employees (left)", Employee.countDocuments({ status: "separated" }));
  await n("Logins (active)", User.countDocuments({ status: "active" }));
  await n("Leave types", LeaveType.countDocuments());
  await n("Leave requests", LeaveRequest.countDocuments());
  await n("  waiting for a decision", LeaveRequest.countDocuments({ "workflow.status": "pending" }));
  await n("Hiring requests", Requisition.countDocuments());
  await n("Job adverts (open)", Vacancy.countDocuments({ status: "open" }));
  await n("Applications", Application.countDocuments());
  await n("Promotions", Movement.countDocuments());
  await n("Exits", Separation.countDocuments());
  await n("Announcements", Announcement.countDocuments());
  await n("Review cycles", ReviewCycle.countDocuments());
  await n("Reviews", Review.countDocuments());
  await n("Disciplinary cases", DisciplinaryCase.countDocuments());
  await n("Audit entries", AuditLog.countDocuments());
  await n("Emails logged", Email.countDocuments());
  const open = await Vacancy.find({ status: "open" }).select("title closesOn").lean();
  console.log("Open adverts close on:", open.map((v) => `${v.title} → ${v.closesOn}`).join("; ") || "none");
  const latestLeave = await LeaveRequest.findOne().sort({ start: -1 }).select("start").lean();
  console.log("Latest leave starts:", latestLeave?.start ?? "none");
  console.log("Demo logins:");
  for (const d of DEMO_ACCOUNTS) {
    const u = await User.findOne({ email: d.email }).lean();
    if (!u) { console.log(`  ${d.role.padEnd(13)} MISSING`); continue; }
    const problems = [
      u.status !== "active" && "disabled",
      u.lockedUntil && new Date(u.lockedUntil) > new Date() && "locked",
      u.mustChangePassword && "must change password",
    ].filter(Boolean);
    const ctx = await ctxForUser(u, null);
    console.log(`  ${d.role.padEnd(13)} ${problems.length ? problems.join(", ") : "ok"} · ${ctx.roleNames.join(", ")} · ${ctx.grants.size} permissions`);
  }
  const report = await verifyChain();
  console.log("Audit chain:", report.ok ? "intact" : `PROBLEM: ${report.problem}`);
  await mongoose.disconnect();
})().catch(async (e) => { console.error(e instanceof Error ? e.message : e); await mongoose.disconnect(); process.exit(1); });
