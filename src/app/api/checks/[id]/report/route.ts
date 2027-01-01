import { requireViewer } from "@/lib/auth";
import { buildReportPdf } from "@/lib/report-pdf";
import { getCheck } from "@/lib/store";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  const check = await getCheck(id, identity.stage, identity.sub);
  if (!check?.result_json) return Response.json({ error: "No verification result yet." }, { status: 404 });
  const pdf = buildReportPdf({
    title: check.title,
    destination: check.destination,
    result: check.result_json,
    generatedAt: new Date().toISOString(),
  });
  return new Response(new Uint8Array(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="verification-report.pdf"`,
      "cache-control": "private, no-store",
    },
  });
}
