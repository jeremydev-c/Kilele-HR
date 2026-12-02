"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCtx } from "@/server/context";
import { runAction, type ActionResult } from "@/server/errors";
import { decideAppeal, decideCase, lodgeAppeal, openCase, respondToCase, scheduleHearing, setCompanion } from "@/server/services/discipline";

const form = (fd: FormData) => Object.fromEntries([...fd.entries()].filter(([k]) => !k.startsWith("$")));

export async function openCaseAction(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  let id = "";
  const result = await runAction(async () => {
    id = await openCase(await requireCtx(), form(fd));
  });
  if (result.error) return result;
  revalidatePath("/", "layout");
  redirect(`/discipline/${id}`);
}

function step(fn: (ctx: Awaited<ReturnType<typeof requireCtx>>, id: string, data: Record<string, unknown>) => Promise<void>, ok: string) {
  return async (id: string, _prev: ActionResult, fd: FormData): Promise<ActionResult> =>
    runAction(async () => {
      const data: Record<string, unknown> = form(fd);
      const panel = fd.getAll("panelIds");
      if (panel.length) data.panelIds = panel.map(String);
      await fn(await requireCtx(), id, data);
      revalidatePath("/", "layout");
      return { ok };
    });
}

export async function respondAction(id: string, prev: ActionResult, fd: FormData) {
  return step(respondToCase, "Your reply has been sent to HR.")(id, prev, fd);
}
export async function hearingAction(id: string, prev: ActionResult, fd: FormData) {
  return step(scheduleHearing, "Hearing set. The employee and the panel have been told.")(id, prev, fd);
}
export async function companionAction(id: string, prev: ActionResult, fd: FormData) {
  return step(setCompanion, "Saved. HR knows who's coming with you.")(id, prev, fd);
}
export async function decideAction(id: string, prev: ActionResult, fd: FormData) {
  return step(decideCase, "Decision recorded. The employee has been told and can read it.")(id, prev, fd);
}
export async function appealAction(id: string, prev: ActionResult, fd: FormData) {
  return step(lodgeAppeal, "Appeal sent. Someone other than the person who decided will hear it.")(id, prev, fd);
}
export async function appealDecisionAction(id: string, prev: ActionResult, fd: FormData) {
  return step(decideAppeal, "Appeal decided. The case is closed and the employee has been told.")(id, prev, fd);
}
