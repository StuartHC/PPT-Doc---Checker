import { Checker } from "../../checker";

export default async function CheckPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Checker checkId={id} />;
}
