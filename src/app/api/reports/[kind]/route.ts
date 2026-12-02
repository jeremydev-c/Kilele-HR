import { getCtx } from "@/server/context";
import { recordDenied, ForbiddenError } from "@/server/errors";
import { exportReport } from "@/server/services/reports";

/** A report as a CSV file for Excel or Google Sheets. Same access checks as the Reports page; every download is audited. */
export async function GET(_req: Request, { params }: { params: Promise<{ kind: string }> }) {
  const ctx = await getCtx();
  if (!ctx) return new Response("Sign in first.", { status: 401 });
  try {
    const { filename, csv } = await exportReport(ctx, (await params).kind);
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      await recordDenied(err.message, "a report download");
      return new Response("Not allowed.", { status: 403 });
    }
    throw err;
  }
}
