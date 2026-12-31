import assert from "node:assert/strict";
import test from "node:test";
import { createCheck, prepareNextPage } from "../src/lib/store";
import { sql } from "../src/lib/db";

async function pdfWithPages(count: number): Promise<Buffer> {
  const mupdf = await import("mupdf");
  const doc = new mupdf.PDFDocument();
  for (let index = 0; index < count; index++) {
    const page = doc.addPage([0, 0, 200, 280], 0, {}, "");
    doc.insertPage(-1, page);
  }
  return Buffer.from(doc.saveToBuffer("compress").asUint8Array());
}

test("concurrent multi-page uploads produce pages 1 through N once each", { timeout: 30_000 }, async () => {
  const check = await createCheck({ stage: "production", title: "Pages", destination: "AE", sub: "user:dev", name: "Dev Viewer" });
  const files = [
    { role: "export_certificate", name: "certificate.pdf", pages: 4 },
    { role: "passport", name: "passport.pdf", pages: 6 },
    { role: "anexo_c", name: "anexo.pdf", pages: 1 },
  ];
  for (const file of files) {
    const bytes = await pdfWithPages(file.pages);
    await sql(
      `insert into documents (id, check_id, role, filename, mime, byte_size, content, read_status, page_count)
       values ($1,$2,$3,$4,'application/pdf',$5,$6,'preparing',$7)`,
      [`${check.id}-${file.role}`, check.id, file.role, file.name, bytes.length, bytes, file.pages],
    );
  }
  await Promise.all(Array.from({ length: 16 }, () => prepareNextPage(check.id, "production")));
  let guard = 0;
  while (guard < 40) {
    guard += 1;
    const step = await prepareNextPage(check.id, "production");
    if (step.done) break;
  }
  for (const file of files) {
    const rows = await sql<{ page_number: number }>(
      `select page_number from pages where document_id = $1 order by page_number`,
      [`${check.id}-${file.role}`],
    );
    assert.deepEqual(rows.map((row) => row.page_number), Array.from({ length: file.pages }, (_, index) => index + 1));
  }
});
