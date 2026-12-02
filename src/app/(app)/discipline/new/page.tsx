import type { Metadata } from "next";
import { requireCtx } from "@/server/context";
import { requirePermission } from "@/server/page";
import { CATEGORY_LABELS, RESPONSE_DAYS, peopleToChoose } from "@/server/services/discipline";
import { ActionForm, FieldError } from "@/components/ActionForm";
import { PageHeader } from "@/components/ui";
import { Input, Select } from "../../people/fields";
import { openCaseAction } from "../actions";

export const metadata: Metadata = { title: "Open a case" };

function todayInNairobi() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date());
}

export default async function NewCasePage({ searchParams }: { searchParams: Promise<{ employee?: string }> }) {
  const ctx = await requireCtx();
  await requirePermission(ctx, "discipline:manage");
  const sp = await searchParams;
  const people = await peopleToChoose(ctx);

  return (
    <>
      <PageHeader
        title="Open a case"
        subtitle="Opening a case issues a show-cause letter: the employee is told the allegation in writing and asked to reply before anything is decided."
        back={{ href: "/discipline", label: "Discipline" }}
      />
      <ActionForm action={openCaseAction} className="card max-w-3xl space-y-5 p-6" confirm="Issue the show-cause letter now? The employee will be emailed to read it in Kilele HR.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Select name="employeeId" label="Employee" required empty="Choose…" defaultValue={sp.employee} options={people.map((p) => ({ value: p.id, label: p.label }))} />
          <Select name="category" label="Kind of matter" required empty="Choose…" options={Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label }))} />
          <Input name="incidentDate" label="When it happened" type="date" required defaultValue={todayInNairobi()} />
          <Input name="respondDays" label="Days to reply" type="number" min="3" defaultValue={RESPONSE_DAYS} hint="3 to 21 days. Seven is usual." />
        </div>
        <div>
          <label className="label" htmlFor="allegation">The allegation <span className="text-red-600">*</span></label>
          <textarea id="allegation" name="allegation" rows={5} required maxLength={3000} className="input" placeholder="What happened, when and where, in plain facts. This is quoted word for word in the letter." />
          <p className="mt-1 text-xs text-stone-500">The employee reads exactly this. Stick to facts, not conclusions.</p>
          <FieldError name="allegation" />
        </div>
        <div>
          <label className="label" htmlFor="evidence">Evidence and notes (HR and the panel only)</label>
          <textarea id="evidence" name="evidence" rows={4} maxLength={5000} className="input" placeholder="e.g. Gate log for 3 to 5 November; email from the shift supervisor; earlier verbal reminders" />
          <FieldError name="evidence" />
        </div>
        <div className="flex justify-end"><button className="btn-primary">Issue show-cause letter</button></div>
      </ActionForm>
    </>
  );
}
