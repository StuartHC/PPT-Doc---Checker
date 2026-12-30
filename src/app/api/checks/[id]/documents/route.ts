import { json, refuseCrossSite, requireViewer } from "@/lib/auth";
import { addDocument, isRole } from "@/lib/store";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  const form = await request.formData();
  const role = String(form.get("role") ?? "");
  const replace = String(form.get("replace") ?? "") === "1";
  if (!isRole(role)) return json({ error: "Choose which document this is." }, 400);
  const files = form.getAll("file").filter((item): item is File => item instanceof File);
  if (!files.length) return json({ error: "Choose a file or take a photo." }, 400);

  if (replace) {
    const { listDocuments, deleteDocument } = await import("@/lib/store");
    const existing = (await listDocuments(id)).filter((doc) => doc.role === role);
    for (const doc of existing) await deleteDocument(id, doc.id, identity.stage);
  }

  const saved = [];
  try {
    for (const file of files) {
      const bytes = Buffer.from(await file.arrayBuffer());
      const doc = await addDocument({
        checkId: id,
        stage: identity.stage,
        role,
        filename: file.name || "photo.jpg",
        mime: file.type || "application/octet-stream",
        bytes,
      });
      saved.push(doc);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read that file.";
    return json({ error: message }, 400);
  }
  return json({ documents: saved }, 201);
}
