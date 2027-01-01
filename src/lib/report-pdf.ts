import { correctiveAction, findingStatus, statusLabel } from "./finding-status";
import type { ComplianceRule } from "./compliance";
import type { CheckResult } from "./types";

export function buildReportPdf(input: {
  title: string;
  destination: string;
  result: CheckResult;
  generatedAt: string;
  origin?: string | null;
  travelDate?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  documents?: string[];
  rules?: ComplianceRule[];
  audit?: string[];
  logo?: { jpeg: Buffer; width: number; height: number };
}): Buffer {
  const lines = [
    "Premier Pet Travel",
    "Internal verification record",
    "This report does not replace official veterinary or government certification.",
    `Shipment: ${input.title}`,
    `Origin: ${input.origin || "not recorded"}`,
    `Destination: ${input.destination}`,
    `Travel date: ${input.travelDate || "not recorded"}`,
    `Outcome: ${input.result.outcome}`,
    `Animals: ${input.result.pets.map((pet) => `${pet.label}${pet.microchip ? ` ${pet.microchip}` : ""}`).join("; ") || "not recorded"}`,
    `Documents reviewed: ${(input.documents ?? []).join(", ") || "stored readings"}`,
    `Approval: ${input.approvedBy ? `${input.approvedBy} ${input.approvedAt ?? ""}`.trim() : "not approved"}`,
    `Generated: ${input.generatedAt}`,
    "",
    "Document consistency",
    ...input.result.findings.slice(0, 60).map((item) => `${statusLabel(findingStatus(item.severity), "en")}: ${item.field} ${item.messageEn} Action: ${correctiveAction(item, "en")}`),
    "",
    "Regulatory checks",
    ...(input.rules?.length
      ? input.rules.map((rule) => `${rule.title}. ${rule.verified ? "Verified" : "Unverified"}. Source: ${rule.source}. Version ${rule.version}.`)
      : ["No destination rules are stored for this check."]),
    "",
    "Audit",
    ...(input.audit?.length ? input.audit.slice(0, 20) : ["No corrections or approval recorded."]),
  ].map(pdfText);

  const pages: string[][] = [];
  for (let index = 0; index < lines.length; index += 42) pages.push(lines.slice(index, index + 42));
  if (!pages.length) pages.push(["Premier Pet Travel"]);

  const objects: string[] = [];
  const pageIds: number[] = [];
  let nextId = 3;
  const fontId = nextId++;
  const imageId = input.logo ? nextId++ : 0;
  for (const page of pages) {
    const contentId = nextId++;
    const pageId = nextId++;
    pageIds.push(pageId);
    const text = ["BT", "/F1 10 Tf", "50 740 Td", ...page.flatMap((line, index) => index === 0 ? [`(${line}) Tj`] : ["0 -14 Td", `(${line}) Tj`]), "ET"].join("\n");
    const draw = input.logo && pageId === pageIds[0] ? `q 42 0 0 42 500 740 cm /Im1 Do Q\n${text}` : text;
    objects.push(`${contentId} 0 obj << /Length ${Buffer.byteLength(draw)} >> stream\n${draw}\nendstream endobj\n`);
    const resources = input.logo
      ? `<< /Font << /F1 ${fontId} 0 R >> /XObject << /Im1 ${imageId} 0 R >> >>`
      : `<< /Font << /F1 ${fontId} 0 R >> >>`;
    objects.push(`${pageId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R /Resources ${resources} >> endobj\n`);
  }
  objects.unshift(
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    `2 0 obj << /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >> endobj\n`,
  );
  objects.push(`${fontId} 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n`);
  if (input.logo) {
    objects.push(`${imageId} 0 obj << /Type /XObject /Subtype /Image /Width ${input.logo.width} /Height ${input.logo.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${input.logo.jpeg.length} >> stream\n`);
    objects.push(input.logo.jpeg.toString("binary"));
    objects.push("\nendstream endobj\n");
  }

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n")];
  const offsets = [0];
  let offset = chunks[0].length;
  for (const object of objects) {
    offsets.push(offset);
    const buf = Buffer.from(object, "binary");
    chunks.push(buf);
    offset += buf.length;
  }
  let xref = `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const item of offsets.slice(1)) xref += `${String(item).padStart(10, "0")} 00000 n \n`;
  xref += `trailer << /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF`;
  chunks.push(Buffer.from(xref));
  return Buffer.concat(chunks);
}

function pdfText(value: string): string {
  return value.replace(/[^\x20-\x7E]/g, "?").replace(/[\\()]/g, "\\$&").slice(0, 110);
}
