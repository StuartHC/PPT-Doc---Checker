import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { requireViewer } from "@/lib/auth";
import { rulesFor } from "@/lib/compliance";
import { buildReportPdf } from "@/lib/report-pdf";
import { getCheck, listAudit, listDocuments } from "@/lib/store";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  const check = await getCheck(id, identity.stage, identity.sub);
  if (!check?.result_json) return Response.json({ error: "No verification result yet." }, { status: 404 });
  const logo = await sharp(await readFile(path.join(process.cwd(), "public/logo.png"))).resize(96, 96).jpeg({ quality: 80 }).toBuffer();
  const meta = await sharp(logo).metadata();
  const documents = await listDocuments(id);
  const audit = await listAudit(id);
  const pdf = buildReportPdf({
    title: check.title,
    destination: check.destination,
    origin: check.origin,
    travelDate: check.travel_date,
    approvedBy: check.approved_by,
    approvedAt: check.approved_at,
    documents: documents.map((doc) => doc.role),
    rules: rulesFor(check.destination),
    audit: audit.map((event) => `${event.created_at} ${event.kind} ${event.field ?? ""} ${event.previous_value ?? ""} -> ${event.next_value ?? ""} ${event.actor_name}`),
    result: check.result_json,
    generatedAt: new Date().toISOString(),
    logo: { jpeg: logo, width: meta.width ?? 96, height: meta.height ?? 96 },
  });
  return new Response(new Uint8Array(pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="verification-report.pdf"`,
      "cache-control": "private, no-store",
    },
  });
}
