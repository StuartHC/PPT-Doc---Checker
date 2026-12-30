import { json, requireViewer } from "@/lib/auth";
import { readerStatus } from "@/lib/reader";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const identity = await requireViewer(request);
  if (identity instanceof Response) return identity;
  const status = readerStatus();
  return json({
    configured: status.configured,
    hosted: Boolean(process.env.CURSOR_APP_ID?.trim()),
  });
}
