/**
 * Adds the Performance and Discipline demo stories to a database that was
 * seeded before those features existed, without wiping anything:
 *   - a "2026 Annual review" part-way through (Mercy can sign hers off,
 *     Faith rates herself, David rates Brian, Kevin disagreed with his)
 *   - three disciplinary cases (John waits for a hearing, Alex has a written
 *     warning on file, Agnes appealed and Brian can decide it)
 * Dated around 2 December 2026, when it was written for the live demo.
 * It goes through the real services, so every step has its history and
 * audit entry. Emails are saved on the Emails page, never sent.
 * Refuses to run if the database already has any review cycle or case.
 *
 *   npx tsx --env-file=.env.local scripts/demo-extras.ts            (dry run: checks only)
 *   npx tsx --env-file=.env.local scripts/demo-extras.ts --apply
 */
process.env.EMAIL_DELIVERY = "seed";

import mongoose from "mongoose";
import { connectDB } from "@/lib/db";
import { User } from "@/server/models/User";
import { Employee } from "@/server/models/Employee";
import { ReviewCycle, Review } from "@/server/models/Performance";
import { DisciplinaryCase } from "@/server/models/Discipline";
import { ctxForUser } from "@/server/context";
import { acknowledgeReview, setGoals, startCycle, submitManagerReview, submitSelfReview } from "@/server/services/performance";
import { decideCase, lodgeAppeal, openCase, respondToCase, scheduleHearing, setCompanion } from "@/server/services/discipline";

const PEOPLE = ["Grace", "Brian", "David", "Collins", "Mercy", "Ian", "Naomi", "Faith", "Kevin", "Lucy", "Victor", "John", "Joseph", "Alex", "Agnes"];
const on = (iso: string, time = "09:00") => new Date(`${iso}T${time}:00+03:00`);

async function main() {
  const apply = process.argv.includes("--apply");
  await connectDB();
  console.log(`Database: ${mongoose.connection.name}${apply ? "" : " (dry run: nothing is changed)"}`);

  // Safety first: never duplicate, and every person in the stories must be here and current.
  const [cycles, cases] = await Promise.all([ReviewCycle.countDocuments(), DisciplinaryCase.countDocuments()]);
  if (cycles || cases) {
    console.log(`Stopped: this database already has ${cycles} review cycle(s) and ${cases} case(s). Nothing was added.`);
    return;
  }
  const ids = new Map<string, string>();
  const missing: string[] = [];
  for (const first of PEOPLE) {
    const e = await Employee.findOne({ firstName: first, status: { $ne: "separated" } }).select("_id").lean();
    const u = e && (await User.findOne({ employeeId: e._id, status: "active" }).select("_id").lean());
    if (!e || !u) missing.push(first);
    else ids.set(first, String(e._id));
  }
  if (missing.length) {
    console.log(`Stopped: not found as current staff with a login: ${missing.join(", ")}. Nothing was added.`);
    return;
  }
  console.log(`All ${PEOPLE.length} people in the stories are current staff with logins.`);
  if (!apply) {
    console.log("Would add: the 2026 Annual review (7 reviews at different steps) and 3 disciplinary cases.");
    return;
  }

  const ctxOf = async (first: string) => ctxForUser((await User.findOne({ employeeId: ids.get(first) }).lean())!, "seed");
  const id = (first: string) => ids.get(first)!;

  // ---- Performance ------------------------------------------------------------
  const cycleId = await startCycle(await ctxOf("Grace"), { name: "2026 Annual review", periodStart: "2026-01-01", periodEnd: "2026-12-31", dueOn: "2026-12-28" }, on("2026-11-12"));
  const reviewOf = async (first: string) => String((await Review.findOne({ cycleId, employeeId: id(first) }).lean())!._id);
  const goalsOf = (goals: [string, string, number][]) => ({ goals: JSON.stringify(goals.map(([title, measure, weight]) => ({ title, measure, weight }))) });
  const rated = (ratings: number[], summary: string, comments: string[] = []) => ({
    ...Object.fromEntries(ratings.flatMap((r, i) => [[`rating_${i}`, String(r)], [`comment_${i}`, comments[i] ?? ""]])), summary,
  });
  type Plan = { goals: [string, string, number][]; self?: [number[], string, string[]?]; manager?: [number[], string, string[]?]; ack?: [boolean, string?] };
  const review = async (who: string, reviewer: string, p: Plan) => {
    const rid = await reviewOf(who);
    await setGoals(await ctxOf(reviewer), rid, goalsOf(p.goals), on("2026-11-16"));
    if (p.self) await submitSelfReview(await ctxOf(who), rid, rated(...p.self), on("2026-11-23"));
    if (p.manager) await submitManagerReview(await ctxOf(reviewer), rid, rated(...p.manager), on("2026-11-27"));
    if (p.ack) await acknowledgeReview(await ctxOf(who), rid, { agree: p.ack[0] ? "yes" : "no", comment: p.ack[1] ?? "" }, on("2026-11-30"));
  };
  const engineering: Plan["goals"] = [
    ["Ship the payments-module rewrite", "Checkout errors down by a third, no P1 incidents after launch", 50],
    ["Mentor a junior engineer through their first year", "They ship a feature end to end by Q3", 25],
    ["Cut CI build time", "Main branch builds in under 8 minutes", 25],
  ];
  await review("Mercy", "Collins", {
    goals: engineering,
    self: [[5, 4, 3], "The payments rewrite was the big one: checkout errors are down 40% and we had no P1s after launch. Mentoring Ian has been the part I enjoyed most. CI is faster but not yet under 8 minutes.", ["Launched in May, errors down 40%.", "Ian shipped bulk export on his own in August.", "Down from 19 to 11 minutes."]],
    manager: [[5, 4, 4], "Mercy had an outstanding year. The payments rewrite was delivered on time and changed how the whole team works. Next year I'd like her to take on technical lead duties for the checkout squad.", ["Best project of the year in Engineering.", "Ian speaks highly of her support.", "Real progress; finish it in Q1."]],
  });
  await review("Ian", "Collins", {
    goals: [
      ["Own the notifications service", "On call for it with fewer than 2 pages a month", 40],
      ["Ship the bulk-export feature", "Released by September and used by 10 clients", 40],
      ["Add tests to the legacy billing code", "Billing module coverage above 70%", 20],
    ],
    self: [[4, 3, 3], "Notifications is stable and bulk export shipped. Billing tests got squeezed by the export work."],
    manager: [[4, 3, 4], "A solid first full year. Ian is reliable on call and took feedback well. More ownership of planning next year."],
    ack: [true, "Thanks, this is fair."],
  });
  await review("Naomi", "Collins", { goals: engineering });
  await review("Faith", "Grace", {
    goals: [
      ["Fill the year's approved roles", "Every approved requisition filled within 60 days", 50],
      ["Launch the careers page with screening questions", "Every advert on the careers page with scored screening by June", 30],
      ["Keep candidates informed", "Every applicant hears back within 10 working days", 20],
    ],
  });
  await review("Kevin", "Grace", {
    goals: [
      ["Keep employee records complete", "Every record has ID, KRA PIN and next of kin by March", 40],
      ["Decide leave on time", "Leave requests decided within 2 working days", 40],
      ["Digitise the paper personnel files", "All files scanned and linked by December", 20],
    ],
    self: [[4, 4, 3], "Records were complete by February and leave turnaround averaged a day and a half. The paper files project stopped in July when I was moved onto the payroll audit."],
    manager: [[3, 4, 2], "Kevin keeps our records in very good shape and leave runs smoothly. The scanning project fell well short of its target and needs a plan for Q1."],
    ack: [false, "The scanning project was paused in July because I led the payroll audit for three months. I'd like that work to be counted here."],
  });
  await review("Brian", "David", {
    goals: [
      ["Move everyone to single sign-on", "All staff on SSO with 2-step verification by August", 50],
      ["Halve laptop setup time for new joiners", "A new laptop ready in under 2 hours", 25],
      ["Run a tested backup restore every quarter", "4 restore drills logged", 25],
    ],
    self: [[4, 5, 3], "SSO went live in September, a month late because of the email migration. New laptops now take about 90 minutes. Three of four restore drills done."],
  });
  await review("Collins", "David", {
    goals: [
      ["Lead the payments squad to the rewrite launch", "Launched by June with no P1s", 60],
      ["Grow the team's next lead", "One engineer ready to lead a squad", 40],
    ],
    self: [[5, 4], "We launched in May. Mercy is ready to lead the checkout squad."],
    manager: [[5, 4], "Collins ran the most important project of the year and grew Mercy into a lead. Excellent."],
    ack: [true],
  });
  await review("Victor", "Lucy", {
    goals: [
      ["Grow logistics accounts", "KES 40M in new annual contracts", 70],
      ["Open the Mombasa pipeline", "10 qualified Mombasa leads by Q4", 30],
    ],
    self: [[5, 4], "Closed the two largest logistics accounts of the year, KES 52M in total. Mombasa has 8 qualified leads."],
    manager: [[5, 5], "Top performer two quarters running, and the reason we're opening Mombasa."],
    ack: [true, "Thank you, Lucy."],
  });
  console.log("Added the 2026 Annual review.");

  // ---- Discipline ----------------------------------------------------------------
  const grace = await ctxOf("Grace");
  const john = await openCase(grace, {
    employeeId: id("John"), category: "absence", incidentDate: "2026-11-24", respondDays: "7",
    allegation: "You were absent from work on 24, 25 and 26 November 2026 without approved leave and without telling your supervisor, Joseph Omondi.",
    evidence: "Gate log shows no entry on the three days. Joseph called him on the 24th and 25th with no answer. No leave request in the system.",
  }, on("2026-11-27"));
  await respondToCase(await ctxOf("John"), john, {
    text: "My mother was taken ill in Nakuru on the 23rd and I travelled overnight. My phone was lost on the way, which is why I couldn't call. I have the hospital admission note and can bring it.",
  }, on("2026-11-30"));

  const alex = await openCase(grace, {
    employeeId: id("Alex"), category: "lateness", incidentDate: "2026-10-16", respondDays: "7",
    allegation: "You reported to work after 9:30 a.m. on 10 days between 1 and 16 October 2026, missing the 8:30 a.m. sales stand-up each time, after a verbal reminder from Lucy Chebet on 29 September.",
    evidence: "Biometric clock-in report for October. Lucy's note of the 29 September conversation.",
  }, on("2026-10-20"));
  await respondToCase(await ctxOf("Alex"), alex, { text: "I accept I was late. The Thika Road works added an hour to my commute and I should have left earlier. It won't happen again." }, on("2026-10-22"));
  await scheduleHearing(grace, alex, { date: "2026-11-03", time: "10:00", where: "HR meeting room", panelIds: [id("Grace"), id("Lucy")] }, on("2026-10-23"));
  await setCompanion(await ctxOf("Alex"), alex, { companion: "Sharon Jepkoech (colleague)" }, on("2026-10-27"));
  await decideCase(grace, alex, {
    notes: "Alex attended with Sharon Jepkoech. He accepted the lateness and explained the road works on Thika Road. Lucy confirmed the verbal reminder on 29 September.",
    decision: "written_warning", reason: "The lateness is admitted and continued after a clear reminder. Alex's honesty and good record otherwise mean a written warning rather than anything stronger.",
  }, on("2026-11-04"));

  const agnes = await openCase(grace, {
    employeeId: id("Agnes"), category: "misconduct", incidentDate: "2026-11-08", respondDays: "5",
    allegation: "On Sunday 8 November 2026 you used company vehicle KDE 214J for a personal trip to Naivasha without permission, driving 186 km.",
    evidence: "Fleet tracker log for KDE 214J on 8 November. Fuel card statement.",
  }, on("2026-11-10"));
  await respondToCase(await ctxOf("Agnes"), agnes, { text: "I took the car to see a supplier's warehouse in Naivasha on the way to a family event. Part of the trip was for work, and I didn't think I needed to ask on a Sunday." }, on("2026-11-12"));
  await scheduleHearing(grace, agnes, { date: "2026-11-19", time: "14:00", where: "HR meeting room", panelIds: [id("Grace"), id("Joseph")] }, on("2026-11-13"));
  await decideCase(grace, agnes, {
    notes: "Agnes attended alone (she chose not to bring anyone). There is no supplier visit in the procurement log for that day. Joseph confirmed weekend use of vehicles needs his written approval.",
    decision: "final_warning", reason: "Using a company vehicle for a personal trip without permission is serious misconduct. No supplier visit was logged. A final written warning.",
  }, on("2026-11-20"));
  await lodgeAppeal(await ctxOf("Agnes"), agnes, {
    grounds: "The supplier visit was real: I met the warehouse manager at Naivasha Logistics Park and can give his number. I accept I should have asked first, but a final warning is too harsh for a first matter.",
  }, on("2026-11-25"));
  console.log("Added 3 disciplinary cases.");
}

main()
  .then(() => mongoose.disconnect())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await mongoose.disconnect();
    process.exit(1);
  });
