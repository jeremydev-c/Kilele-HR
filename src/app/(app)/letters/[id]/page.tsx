import { redirect } from "next/navigation";

/**
 * The address in HR's confidential emails. It says nothing about what the
 * letter is, so a link seen in an inbox gives nothing away; signed-in users
 * are taken straight to it (and the case page checks who may read it).
 */
export default async function LetterLink({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/discipline/${encodeURIComponent(id)}`);
}
