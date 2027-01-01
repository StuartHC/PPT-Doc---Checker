import type { CheckResult } from "./types";

export function buildReportPdf(input: {
  title: string;
  destination: string;
  result: CheckResult;
  generatedAt: string;
}): Buffer {
  const lines = [
    "Premier Pet Travel",
    "Internal verification record",
    "This report does not replace official veterinary or government certification.",
    `Shipment: ${input.title}`,
    `Destination: ${input.destination}`,
    `Outcome: ${input.result.outcome}`,
    `Generated: ${input.generatedAt}`,
    "",
    ...input.result.findings.slice(0, 40).map((item) => `${item.severity}: ${item.field} ${item.messageEn}`),
  ].map(pdfText);
  const content = ["BT", "/F1 11 Tf", "50 780 Td", ...lines.flatMap((line, index) => index === 0 ? [`(${line}) Tj`] : ["0 -16 Td", `(${line}) Tj`]), "ET"].join("\n");
  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${Buffer.byteLength(content)} >> stream\n${content}\nendstream endobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
  ];
  let offset = 9;
  const offsets = [0];
  let body = "%PDF-1.4\n";
  for (const object of objects) {
    offsets.push(offset);
    body += object;
    offset += Buffer.byteLength(object);
  }
  const xref = offsets.length;
  body += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const item of offsets.slice(1)) body += `${String(item).padStart(10, "0")} 00000 n \n`;
  body += `trailer << /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF`;
  void xref;
  return Buffer.from(body);
}

function pdfText(value: string): string {
  return value.replace(/[^\x20-\x7E]/g, "?").replace(/[\\()]/g, "\\$&").slice(0, 110);
}
