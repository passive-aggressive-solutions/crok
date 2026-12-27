import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { MajorStepUp } from "@/components/major-step-up";
import { getLabGpuState, setLabGpuMode } from "@/lib/lab-gpu";
import { LAB_GPU_SCOPE } from "@/lib/lab-gpu-core";

/** Shown on chat AI and OCR while the lab switch is on. */
export function LabGpuNotice() {
  const state = useQuery({
    queryKey: ["lab-gpu"],
    queryFn: () => getLabGpuState(),
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
  if (!state.data?.enabled) return null;
  return (
    <p
      data-testid="lab-gpu-notice"
      role="status"
      className="rounded-sm border border-warn/50 bg-warn/10 px-3 py-2 text-sm"
    >
      {state.data.notice}
    </p>
  );
}

/**
 * Owner or admin of this install. Turning it on asks for step-up.
 * Turning it off saves at once.
 */
export function LabGpuSwitch() {
  const qc = useQueryClient();
  const state = useQuery({
    queryKey: ["lab-gpu"],
    queryFn: () => getLabGpuState(),
    staleTime: 15_000,
  });
  const [arming, setArming] = useState(false);
  const [grant, setGrant] = useState<string | null>(null);
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: (input: { enabled: boolean; grantId: string }) => setLabGpuMode({ data: input }),
    onSuccess: (_data, input) => {
      setArming(false);
      setGrant(null);
      setError("");
      qc.setQueryData(["lab-gpu"], (old: { enabled: boolean; canFlip: boolean; notice: string } | undefined) =>
        old ? { ...old, enabled: input.enabled } : old,
      );
      void qc.invalidateQueries({ queryKey: ["lab-gpu"] });
      void qc.invalidateQueries({ queryKey: ["shell-notices"] });
    },
    onError: (err) => {
      setArming(false);
      setError(err instanceof Error ? err.message : "Could not change Lab GPU mode.");
    },
  });
  useEffect(() => {
    if (!arming || grant === null || save.isPending) return;
    save.mutate({ enabled: true, grantId: grant });
  }, [arming, grant, save.isPending, save.mutate]);

  if (!state.data?.canFlip) return null;
  const on = arming || state.data.enabled;
  return (
    <div className="rounded-sm border border-border bg-surface px-3 py-2" data-testid="lab-gpu-switch-row">
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          data-testid="lab-gpu-switch"
          checked={on}
          disabled={save.isPending}
          onChange={(event) => {
            setError("");
            if (event.target.checked) {
              setGrant(null);
              setArming(true);
              return;
            }
            setArming(false);
            setGrant(null);
            save.mutate({ enabled: false, grantId: "" });
          }}
        />
        Lab GPU mode
      </label>
      <p className="mt-1 text-xs text-muted">
        Off until an owner or admin turns it on. On pauses chat AI and OCR so the coder can use the one GPU.
      </p>
      {arming ? (
        <div className="mt-2">
          <MajorStepUp action="ai.lab-gpu" scope={LAB_GPU_SCOPE} onGrant={setGrant} idPrefix="lab-gpu" />
        </div>
      ) : null}
      {error ? (
        <p className="mt-1 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
