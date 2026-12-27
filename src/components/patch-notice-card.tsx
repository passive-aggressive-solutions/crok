import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MutationStatus } from "@/components/save/save-status";
import { useClientNow } from "@/components/use-client-now";
import { formatDeviceDateTime } from "@/lib/clock-time";
import { getPatchNoticeSetting, setPatchNotice } from "@/lib/patch-notice";

/** Owner/Admin switch. A single checkbox saves on change. */
export function PatchNoticeCard() {
  const qc = useQueryClient();
  const now = useClientNow(30_000);
  const q = useQuery({ queryKey: ["patch-notice-setting"], queryFn: () => getPatchNoticeSetting() });
  const save = useMutation({
    mutationFn: (on: boolean) => setPatchNotice({ data: { on } }),
    onSuccess: (next) => {
      qc.setQueryData(["patch-notice-setting"], next);
      void qc.invalidateQueries({ queryKey: ["shell-notices"] });
    },
  });
  if (q.isError) return <p className="mt-3 text-sm text-muted">Patch notice could not be loaded.</p>;
  if (!q.data?.canEdit) return null;
  const until = q.data.on && q.data.expiresAt && now ? formatDeviceDateTime(new Date(q.data.expiresAt)) : "";
  const detail = q.data.on
    ? until
      ? `On until ${until}. It turns off by itself.`
      : "On. It turns off by itself."
    : q.data.expired
      ? "Off. The last window ended."
      : "Off. Turning it on shows the notice for 2 hours.";
  return (
    <section className="mt-3 rounded-xl border border-border bg-surface p-3" data-testid="patch-notice-setting">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4"
            checked={q.data.on}
            disabled={save.isPending}
            data-testid="patch-notice-toggle"
            onChange={(event) => save.mutate(event.target.checked)}
          />
          <span className="break-words">{q.data.message}</span>
        </label>
        <MutationStatus
          pending={save.isPending}
          error={save.isError}
          success={save.isSuccess}
          onRetry={() => save.mutate(!q.data?.on)}
        />
      </div>
      <p className="mt-1 text-xs text-muted" data-testid="patch-notice-detail">
        {detail} Owner and Admin. Signed-in people see it on every screen until it expires.
      </p>
      {save.isError ? (
        <p className="mt-1 text-xs text-danger">{save.error instanceof Error ? save.error.message : "Could not save."}</p>
      ) : null}
    </section>
  );
}
