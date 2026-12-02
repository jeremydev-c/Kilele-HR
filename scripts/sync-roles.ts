/**
 * Gives the built-in roles any permissions added to src/server/roles.ts since
 * the database was seeded (e.g. Performance and Discipline). Only ever ADDS:
 * a grant an admin removed or added by hand is left alone, data is untouched,
 * and custom roles aren't changed. Shows what it would do unless --apply.
 *
 *   npx tsx --env-file=.env.local scripts/sync-roles.ts            (dry run)
 *   npx tsx --env-file=.env.local scripts/sync-roles.ts --apply
 */
import mongoose from "mongoose";
import { connectDB } from "@/lib/db";
import { Role } from "@/server/models/Role";
import { SYSTEM_ROLES } from "@/server/roles";
import { record, SYSTEM } from "@/server/audit";

async function main() {
  const apply = process.argv.includes("--apply");
  await connectDB();
  console.log(`Database: ${mongoose.connection.name}${apply ? "" : " (dry run: nothing is changed)"}`);
  let changed = 0;
  for (const def of SYSTEM_ROLES) {
    const role = await Role.findOne({ name: def.name, system: true }).lean<{ _id: unknown; grants: string[] }>();
    if (!role) { console.log(`- ${def.name}: not in this database, skipped`); continue; }
    if (role.grants.includes("*")) { console.log(`- ${def.name}: has every permission already`); continue; }
    const missing = def.grants.filter((g) => !role.grants.includes(g));
    if (!missing.length) { console.log(`- ${def.name}: up to date`); continue; }
    console.log(`- ${def.name}: adding ${missing.join(", ")}`);
    if (apply) {
      await Role.updateOne({ _id: role._id }, { $addToSet: { grants: { $each: missing } } });
      await record(SYSTEM, {
        action: "role.update",
        entity: "role",
        entityId: String(role._id),
        summary: `Added new built-in permissions to ${def.name}: ${missing.join(", ")}`,
      });
      changed++;
    }
  }
  if (apply) console.log(`Done: ${changed} role(s) updated.`);
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  await mongoose.disconnect();
  process.exit(1);
});
