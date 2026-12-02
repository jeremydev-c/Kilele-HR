import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight, Plus, Scale } from "lucide-react";
import { requireCtx } from "@/server/context";
import { listCases, OUTCOME_LABELS } from "@/server/services/discipline";
import { Badge, Empty, PageHeader, fmtDate, fmtDateTime } from "@/components/ui";

export const metadata: Metadata = { title: "Discipline" };

type Row = Awaited<ReturnType<typeof listCases>>["cases"][number];
const TONE = { response: "amber", hearing: "blue", decided: "violet", appeal: "amber", closed: "gray" } as const;

function Rows({ rows, who }: { rows: Row[]; who: boolean }) {
  return (
    <ul className="divide-y divide-stone-100">
      {rows.map((r) => (
        <li key={r.id}>
          <Link href={`/discipline/${r.id}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 hover:bg-stone-50">
            <span className="min-w-0">
              <span className="block font-medium">{who ? r.employeeName : r.category}</span>
              <span className="block text-xs text-stone-500">
                {r.number}{who && ` · ${r.category}`}
                {r.hearingAt && ` · hearing ${fmtDateTime(r.hearingAt)}`}
                {!r.hearingAt && ` · letter ${fmtDate(r.openedAt)}`}
              </span>
            </span>
            <span className="flex items-center gap-2">
              {r.replyLate && <Badge tone="red">Reply overdue</Badge>}
              {r.status === "closed" && r.decision && <span className="text-sm text-stone-600">{OUTCOME_LABELS[r.decision]}</span>}
              <Badge tone={TONE[r.status]}>{r.statusLabel}</Badge>
              <ChevronRight className="size-4 text-stone-400" />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default async function DisciplinePage() {
  const ctx = await requireCtx();
  const { cases, mine, canOpen } = await listCases(ctx);
  const open = cases.filter((c) => c.status !== "closed");
  const closed = cases.filter((c) => c.status === "closed");

  return (
    <>
      <PageHeader
        title="Discipline"
        subtitle="Confidential. A fair hearing every time: the allegation in writing, a reply, a hearing with a companion, a decision, and the right to appeal."
        actions={canOpen && <Link href="/discipline/new" className="btn-primary"><Plus className="size-4" /> Open a case</Link>}
      />

      {mine.length > 0 && (
        <section className="card mb-6 overflow-hidden">
          <h2 className="border-b border-stone-200 px-4 py-3 font-semibold">Letters to you</h2>
          <Rows rows={mine} who={false} />
        </section>
      )}

      {(canOpen || cases.length > 0) && (
        <section className="card mb-6 overflow-hidden">
          <h2 className="border-b border-stone-200 px-4 py-3 font-semibold">Open cases</h2>
          {open.length ? <Rows rows={open} who /> : <Empty icon={Scale}>No open cases.</Empty>}
        </section>
      )}

      {closed.length > 0 && (
        <details className="card overflow-hidden">
          <summary className="cursor-pointer px-4 py-3 font-semibold">Closed cases ({closed.length})</summary>
          <div className="border-t border-stone-200"><Rows rows={closed} who /></div>
        </details>
      )}
    </>
  );
}
