import { useQuery } from "@tanstack/react-query";
import { getTerms } from "@/lib/terms";

export function PrintTerms({ termsId }: { termsId: number | null }) {
  const q = useQuery({
    queryKey: ["terms-doc", termsId],
    queryFn: () => getTerms({ data: { id: termsId! } }),
    enabled: Boolean(termsId),
  });
  if (!termsId || !q.data) return null;
  return (
    <section className="mt-8 hidden print:block">
      <h2 className="font-display text-lg font-semibold">{q.data.title}</h2>
      <pre className="mt-3 whitespace-pre-wrap font-sans text-xs leading-5">{q.data.body}</pre>
    </section>
  );
}
