import { useQuery } from "@tanstack/react-query";
import { myAccess } from "@/lib/access";
import { canEditEstimateSetup } from "@/lib/estimate-setup-core";

/** True once we know this person may change shop estimating defaults. */
export function useCanEditEstimateSetup(): { ready: boolean; canEdit: boolean } {
  const q = useQuery({
    queryKey: ["my-access"],
    queryFn: () => myAccess(),
    staleTime: 30_000,
  });
  return {
    ready: q.isSuccess,
    canEdit: q.data ? canEditEstimateSetup(q.data) : false,
  };
}
