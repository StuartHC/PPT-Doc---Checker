import { json, refuseCrossSite, requireViewer } from "@/lib/auth";
import { keyDetailsError } from "@/lib/key-details";
import { saveKeyDetails } from "@/lib/store";
import { staffDate } from "@/lib/normalize";
import type { KeyDetails } from "@/lib/types";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const blocked = refuseCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  const body = await request.json().catch(() => null) as { details?: KeyDetails; readOtherPapers?: boolean } | null;
  const details = body?.details;
  if (!details) return json({ error: "Enter the key details." }, 400);
  const error = keyDetailsError({
    microchip: details.microchip ?? "",
    rabiesDate: details.rabiesDate ?? "",
    rabiesBatch: details.rabiesBatch ?? "",
    breed: details.breed ?? "",
    dateOfBirth: details.dateOfBirth ?? "",
    sex: details.sex ?? "",
    neutered: details.neutered ?? "",
  });
  if (error) return json({ error }, 400);
  try {
    const check = await saveKeyDetails(id, identity.stage, {
      microchip: details.microchip.trim(),
      rabiesDate: staffDate(details.rabiesDate),
      rabiesBatch: details.rabiesBatch.trim(),
      breed: details.breed.trim(),
      dateOfBirth: staffDate(details.dateOfBirth),
      sex: details.sex.trim(),
      neutered: (details.neutered ?? "").trim(),
    }, body?.readOtherPapers === true, identity.sub);
    return json({ check });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "Could not save the details.";
    return json({ error: message }, message === "Check not found." ? 404 : 400);
  }
}
