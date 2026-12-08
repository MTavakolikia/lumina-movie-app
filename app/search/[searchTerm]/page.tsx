import { redirect } from "next/navigation";

/* Old /search/[term] URLs now belong to the query-based search page. */

export default async function LegacySearchRedirect({
  params,
}: {
  params: Promise<{ searchTerm: string }>;
}) {
  const { searchTerm } = await params;
  // The destination is always a local path; encodeURIComponent prevents
  // header/URL injection through the dynamic segment.
  const term = searchTerm.slice(0, 200);
  redirect(`/search?q=${encodeURIComponent(term)}`);
}
