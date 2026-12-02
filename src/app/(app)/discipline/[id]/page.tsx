import type { Metadata } from "next";
import Link from "next/link";
import { Check, Lock, UserMinus } from "lucide-react";
import { requireCtx } from "@/server/context";
import { load } from "@/server/page";
import { APPEAL_DAYS, OUTCOME_LABELS, getCase, peopleToChoose } from "@/server/services/discipline";
import { OUTCOMES, type Outcome } from "@/server/models/Discipline";
import { ActionForm, FieldError } from "@/components/ActionForm";
import { Badge, PageHeader, fmtDate, fmtDateTime } from "@/components/ui";
import { Input, Select } from "../../people/fields";
import { appealAction, appealDecisionAction, companionAction, decideAction, hearingAction, respondAction } from "../actions";

export const metadata: Metadata = { title: "Case" };

const TIME_SLOTS = Array.from({ length: 41 }, (_, i) => {
  const t = `${String(8 + Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`;
  return { value: t, label: t };
});
function todayInNairobi() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date());
}

const STEPS = ["Letter", "Reply", "Hearing", "Decision", "Appeal"] as const;
const AT: Record<string, number> = { response: 1, hearing: 2, decided: 3, appeal: 4, closed: 5 };

function Stepper({ status, appealed }: { status: string; appealed: boolean }) {
  const at = AT[status];
  return (
    <ol className="mb-6 grid grid-cols-3 gap-2 sm:grid-cols-5">
      {STEPS.map((s, i) => {
        const skipped = s === "Appeal" && status === "closed" && !appealed;
        const done = i < at && !skipped;
        return (
          <li key={s} className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-sm ${i === at ? "border-stone-900 bg-white font-medium" : done ? "border-stone-200 bg-stone-50 text-stone-600" : "border-dashed border-stone-200 text-stone-400"}`}>
            <span className={`flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] ${done ? "bg-emerald-600 text-white" : i === at ? "bg-stone-900 text-white" : "bg-stone-100"}`}>
              {done ? <Check className="size-3" strokeWidth={3} /> : i + 1}
            </span>
            {skipped ? "No appeal" : s}
          </li>
        );
      })}
    </ol>
  );
}

function Panel({ title, children, tone = "" }: { title: string; children: React.ReactNode; tone?: string }) {
  return (
    <section className={`card p-5 ${tone}`}>
      <h2 className="mb-3 font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Quote({ children }: { children: React.ReactNode }) {
  return <blockquote className="rounded-lg border-l-4 border-stone-300 bg-stone-50 px-4 py-3 whitespace-pre-line">{children}</blockquote>;
}

export default async function CasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireCtx();
  const { role, status, statusLabel, c, can } = await load(getCase(ctx, id));
  const panelChoices = can.schedule ? await peopleToChoose(ctx, c.employeeId) : [];
  const first = c.employeeName.split(" ")[0];
  const you = role === "employee";
  const lighter = (o: Outcome) => OUTCOMES.filter((x) => x !== "no_action" && OUTCOMES.indexOf(x) < OUTCOMES.indexOf(o));

  return (
    <>
      <PageHeader
        title={you ? "A letter from HR" : c.employeeName}
        subtitle={`${c.number} · ${c.category} · ${c.jobTitle}`}
        back={{ href: "/discipline", label: "Discipline" }}
        actions={<><Badge><Lock className="mr-1 size-3" /> Confidential</Badge><Badge tone={status === "closed" ? "gray" : "blue"}>{statusLabel}</Badge></>}
      />
      <Stepper status={status} appealed={!!c.appeal} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6">
          <Panel title="Show-cause letter">
            <div className="space-y-3 text-[15px] leading-relaxed">
              <p className="text-sm text-stone-500">{fmtDate(c.showCause.issuedAt)} · Ref. {c.number}</p>
              <p>Dear {first},</p>
              <p>It has been reported that on {fmtDate(c.incidentDate)}:</p>
              <Quote>{c.allegation}</Quote>
              <p>
                Please explain in writing why disciplinary action should not be taken against you. Reply in Kilele HR by <b>{fmtDate(c.showCause.respondBy)}</b>.
                No decision has been made: your reply will be considered first, and you will be invited to a hearing.
              </p>
              <p>At the hearing you may bring a colleague or a shop-floor union representative of your choice (Employment Act 2007, section 41).</p>
              <p>{c.openedByName}<br /><span className="text-stone-500">Human Resources, Kilele Group</span></p>
            </div>
          </Panel>

          {c.evidence && (
            <Panel title="Evidence and notes">
              <p className="mb-2 text-xs text-stone-500">HR and the panel only. Not in the letter.</p>
              <p className="whitespace-pre-line">{c.evidence}</p>
            </Panel>
          )}

          <Panel title={you ? "Your reply" : `${first}'s reply`}>
            {c.response ? (
              <>
                <Quote>{c.response.text}</Quote>
                <p className="mt-2 text-xs text-stone-500">Sent {fmtDateTime(c.response.at)}</p>
              </>
            ) : can.respond ? (
              <ActionForm action={respondAction.bind(null, id)} className="space-y-3" confirm="Send your reply to HR? You can't change it after.">
                <label className="label" htmlFor="text">Your explanation</label>
                <textarea id="text" name="text" rows={7} maxLength={5000} required className="input" placeholder="Your side of what happened, and anything HR should take into account." />
                <FieldError name="text" />
                <button className="btn-primary">Send my reply</button>
              </ActionForm>
            ) : (
              <p className="text-sm text-stone-500">{c.hearing ? "No reply was sent by the deadline." : `Waiting for a reply by ${fmtDate(c.showCause.respondBy)}.`}</p>
            )}
            {can.waitingForReply && <p className="mt-3 text-sm text-stone-500">You can set the hearing once {first} replies, or after {fmtDate(c.showCause.respondBy)} if they don&apos;t.</p>}
          </Panel>

          {(c.hearing || can.schedule) && (
            <Panel title="Hearing">
              {c.hearing && (
                <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                  <div><dt className="text-stone-500">When</dt><dd className="font-medium">{fmtDateTime(c.hearing.at)}</dd></div>
                  <div><dt className="text-stone-500">Where</dt><dd className="font-medium">{c.hearing.where}</dd></div>
                  <div><dt className="text-stone-500">Panel</dt><dd>{c.hearing.panel.map((p) => p.name).join(", ")}</dd></div>
                  <div><dt className="text-stone-500">{you ? "You're bringing" : `${first} is bringing`}</dt><dd>{c.hearing.companion || <span className="text-stone-400">No one named yet</span>}</dd></div>
                </dl>
              )}
              {c.hearing?.notes && (
                <div className="mt-4 border-t border-stone-100 pt-3">
                  <p className="text-sm font-medium text-stone-500">What was said</p>
                  <p className="mt-1 whitespace-pre-line">{c.hearing.notes}</p>
                </div>
              )}
              {can.companion && (
                <ActionForm action={companionAction.bind(null, id)} className="mt-4 flex flex-wrap items-end gap-3 border-t border-stone-100 pt-4">
                  <div className="min-w-0 flex-1">
                    <label className="label" htmlFor="companion">Who will come with you?</label>
                    <input id="companion" name="companion" defaultValue={c.hearing?.companion ?? ""} className="input" placeholder="e.g. Ruth Nyambura (colleague) or your union rep" />
                    <FieldError name="companion" />
                  </div>
                  <button className="btn-secondary">Save</button>
                </ActionForm>
              )}
              {can.schedule && (
                <ActionForm action={hearingAction.bind(null, id)} className={`space-y-4 ${c.hearing ? "mt-4 border-t border-stone-100 pt-4" : ""}`}>
                  {c.hearing && <p className="text-sm font-medium">Move the hearing</p>}
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Input name="date" label="Date" type="date" required min={todayInNairobi()} />
                    <Select name="time" label="Time (Nairobi)" required defaultValue="10:00" options={TIME_SLOTS} />
                    <Input name="where" label="Where" required placeholder="HR meeting room" />
                  </div>
                  <fieldset>
                    <legend className="label">Panel (1 to 3 people)</legend>
                    <div className="grid max-h-48 gap-1 overflow-y-auto rounded-lg border border-stone-200 p-2 sm:grid-cols-2">
                      {panelChoices.map((p) => (
                        <label key={p.id} className="flex items-center gap-2 text-sm">
                          <input type="checkbox" name="panelIds" value={p.id} defaultChecked={p.id === ctx.employee?.id} className="accent-brand-600" /> {p.name}
                        </label>
                      ))}
                    </div>
                    <FieldError name="panelIds" />
                  </fieldset>
                  <button className="btn-primary">{c.hearing ? "Move the hearing" : "Set the hearing"}</button>
                </ActionForm>
              )}
            </Panel>
          )}

          {can.decide && (
            <Panel title="Record the outcome">
              <ActionForm action={decideAction.bind(null, id)} className="space-y-4" confirm={`Record this decision? ${first} will be told and can appeal within ${APPEAL_DAYS} days.`}>
                <div>
                  <label className="label" htmlFor="notes">What was said at the hearing</label>
                  <textarea id="notes" name="notes" rows={5} maxLength={8000} required className="input" placeholder={`Who attended, ${first}'s explanation, and anything the panel asked`} />
                  <FieldError name="notes" />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Select name="decision" label="Outcome" required empty="Choose…" options={OUTCOMES.map((o) => ({ value: o, label: OUTCOME_LABELS[o] }))} />
                  <Input name="suspensionDays" label="Suspension days" type="number" min="1" hint="Only for a suspension (1 to 30)." />
                </div>
                <div>
                  <label className="label" htmlFor="reason">Why</label>
                  <textarea id="reason" name="reason" rows={4} maxLength={3000} required className="input" placeholder="The findings, and why this outcome is fair" />
                  <FieldError name="reason" />
                </div>
                <p className="text-xs text-stone-500">Warnings stay on file for 3 (verbal), 6 (written) or 12 months (final). Dismissal then goes through Exits as a termination.</p>
                <button className="btn-primary">Record the outcome</button>
              </ActionForm>
            </Panel>
          )}

          {c.outcome && (
            <Panel title="Decision" tone={c.appeal?.result ? "" : "border-stone-300"}>
              <p className="text-xl font-semibold">
                {OUTCOME_LABELS[c.outcome.decision as Outcome]}
                {c.outcome.decision === "suspension" && ` for ${c.outcome.suspensionDays} day${c.outcome.suspensionDays === 1 ? "" : "s"}`}
              </p>
              <p className="mt-2 whitespace-pre-line">{c.outcome.reason}</p>
              <p className="mt-2 text-xs text-stone-500">
                {c.outcome.decidedByName} · {fmtDateTime(c.outcome.decidedAt)}
                {c.outcome.expiresOn && ` · on file until ${fmtDate(c.outcome.expiresOn)}`}
                {c.outcome.appealBy && ` · appeal by ${fmtDate(c.outcome.appealBy)}`}
              </p>
            </Panel>
          )}

          {can.appeal && (
            <Panel title="Appeal">
              <p className="mb-3 text-sm text-stone-600">If you think the decision is wrong or too harsh, you can appeal until {fmtDate(c.outcome?.appealBy)}. Someone who wasn&apos;t part of the decision will hear it.</p>
              <ActionForm action={appealAction.bind(null, id)} className="space-y-3" confirm="Send your appeal?">
                <label className="label" htmlFor="grounds">Why the decision should change</label>
                <textarea id="grounds" name="grounds" rows={5} maxLength={5000} required className="input" />
                <FieldError name="grounds" />
                <button className="btn-primary">Send my appeal</button>
              </ActionForm>
            </Panel>
          )}

          {c.appeal && (
            <Panel title="Appeal">
              <Quote>{c.appeal.grounds}</Quote>
              <p className="mt-2 text-xs text-stone-500">Lodged {fmtDateTime(c.appeal.at)}</p>
              {c.appeal.result && (
                <div className="mt-4 border-t border-stone-100 pt-3">
                  <p className="font-semibold">
                    {c.appeal.result === "upheld" ? "Decision upheld" : c.appeal.result === "overturned" ? "Decision overturned: no action" : `Reduced to ${OUTCOME_LABELS[c.appeal.newDecision as Outcome].toLowerCase()}`}
                  </p>
                  <p className="mt-1 whitespace-pre-line">{c.appeal.reason}</p>
                  <p className="mt-2 text-xs text-stone-500">{c.appeal.decidedByName} · {fmtDateTime(c.appeal.decidedAt)}</p>
                </div>
              )}
              {can.appealConflict && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">You made the first decision, so someone else in HR must decide this appeal.</p>}
              {can.decideAppeal && (
                <ActionForm action={appealDecisionAction.bind(null, id)} className="mt-4 space-y-3 border-t border-stone-100 pt-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Select name="result" label="Result" required empty="Choose…" options={[
                      { value: "upheld", label: "Uphold the decision" },
                      { value: "reduced", label: "Reduce it" },
                      { value: "overturned", label: "Overturn it (no action)" },
                    ]} />
                    <Select name="newDecision" label="Reduced to" empty="Only when reducing" options={lighter(c.outcome!.decision as Outcome).map((o) => ({ value: o, label: OUTCOME_LABELS[o] }))} />
                  </div>
                  <div>
                    <label className="label" htmlFor="appeal-reason">Why</label>
                    <textarea id="appeal-reason" name="reason" rows={4} maxLength={3000} required className="input" />
                    <FieldError name="reason" />
                  </div>
                  <button className="btn-primary">Decide the appeal</button>
                </ActionForm>
              )}
            </Panel>
          )}
        </div>

        <aside className="min-w-0 space-y-6">
          {c.standing && status === "closed" && (
            <section className="card p-5">
              <h2 className="text-sm font-semibold text-stone-500">Outcome that stands</h2>
              <p className="mt-1 text-lg font-semibold">{OUTCOME_LABELS[c.standing]}</p>
              {can.startTermination && (
                <Link href={`/separations/new?employee=${c.employeeId}&kind=termination`} className="btn-secondary mt-3"><UserMinus className="size-4" /> Start the termination</Link>
              )}
            </section>
          )}
          <section className="card p-5">
            <h2 className="mb-2 text-sm font-semibold text-stone-500">History</h2>
            <ol className="space-y-2 text-sm">
              {c.history.map((h, i) => (
                <li key={i}>
                  <p>{h.note}</p>
                  <p className="text-xs text-stone-500">{h.byName} · {fmtDateTime(h.at)}</p>
                </li>
              ))}
            </ol>
          </section>
          {role !== "employee" && (
            <p className="px-1 text-xs text-stone-500">
              Opened by {c.openedByName}. {role === "panel" ? "You can read this case because you're on the hearing panel." : "Only HR, the panel and the employee can read this case."}
            </p>
          )}
        </aside>
      </div>
    </>
  );
}
