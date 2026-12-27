import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { MajorStepUp } from "@/components/major-step-up";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Input, Label } from "@/components/ui/input";
import { getGrokSettings, saveGrokSettings } from "@/lib/ai-chat";
import { grokCapPercent, GROK_OWNER_ONLY, XAI_AUP_URL, XAI_TERMS_URL } from "@/lib/grok-core";

type Draft = {
  enabled: boolean;
  acknowledged: boolean;
  modelIds: string[];
  monthlyCap: number | null;
};

function sameIds(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((id, i) => id === right[i]);
}

/**
 * The software owner turns Grok on for this company.
 * Anyone else who can open Models sees the same form read-only.
 * The save stays dim until the form changes. Turning it on asks for step-up.
 */
export function GrokSettings() {
  const qc = useQueryClient();
  const desk = useQuery({ queryKey: ["grok-settings"], queryFn: () => getGrokSettings() });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [grant, setGrant] = useState<string | null>(null);
  const saved = desk.data;
  const form = draft ?? (saved
    ? { enabled: saved.enabled, acknowledged: saved.acknowledged, modelIds: saved.modelIds, monthlyCap: saved.monthlyCap }
    : null);
  const dirty = Boolean(
    saved && form && (
      form.enabled !== saved.enabled
      || form.acknowledged !== saved.acknowledged
      || form.monthlyCap !== saved.monthlyCap
      || !sameIds(form.modelIds, saved.modelIds)
    ),
  );
  const turningOn = Boolean(form?.enabled && saved && !saved.enabled);
  const valid = Boolean(form && (!form.enabled || form.acknowledged) && (!turningOn || grant !== null));
  const save = useMutation({
    mutationFn: () => {
      if (!form) throw new Error("Grok settings are still loading.");
      if (saved?.canChange !== true) throw new Error(GROK_OWNER_ONLY);
      return saveGrokSettings({
        data: {
          enabled: form.enabled,
          acknowledged: form.acknowledged,
          modelIds: form.modelIds,
          monthlyCap: form.monthlyCap,
          grantId: grant ?? "",
        },
      });
    },
    onSuccess: () => {
      setDraft(null);
      setGrant(null);
      void qc.invalidateQueries({ queryKey: ["grok-settings"] });
      void qc.invalidateQueries({ queryKey: ["ai-desk"] });
      void qc.invalidateQueries({ queryKey: ["ai-audit"] });
    },
  });
  // Show a failed load as the error, not as "Loading Grok…" forever.
  if (desk.isError) return <p className="text-sm text-danger">{(desk.error as Error).message}</p>;
  if (desk.isPending || !form || !saved) return <p className="text-sm text-muted">Loading Grok…</p>;
  const pct = grokCapPercent(saved.monthTokens, saved.monthlyCap);
  const locked = saved.canChange !== true;
  return (
    <form
      data-testid="grok-settings"
      className="mt-4 border-t border-border pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!locked && dirty && valid) save.mutate();
      }}
    >
      {locked ? null : (
        <StickySaveBar
          edge="inline"
          dirty={dirty}
          valid={valid}
          pending={save.isPending}
          error={save.isError ? (save.error as Error).message : null}
          saveLabel="Save Grok"
          onSave={() => save.mutate()}
          onDiscard={() => {
            setDraft(null);
            setGrant(null);
          }}
        />
      )}
      <h2 className="text-sm font-medium">Grok</h2>
      {locked ? (
        <p className="mt-1 text-xs text-muted" data-testid="grok-owner-only">
          Only the software owner can change Grok or send a prompt to xAI.
        </p>
      ) : null}
      <p className="mt-1 text-xs text-muted">
        {locked
          ? "Grok stays out of your model list. CUI, ITAR, and export-controlled text stay on the local model."
          : "Off until you turn it on. People then pick an allowed Grok model in the same list as the local models. CUI, ITAR, and export-controlled text stay on the local model."}
      </p>
      <label className="mt-3 flex min-h-11 items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          data-testid="grok-ack"
          checked={form.acknowledged}
          disabled={locked}
          onChange={(event) => setDraft({ ...form, acknowledged: event.target.checked })}
        />
        <span>
          I understand prompts sent to Grok leave this server and are sent to xAI under its{" "}
          <a className="underline" href={XAI_TERMS_URL} target="_blank" rel="noreferrer">terms</a>
          {" "}and{" "}
          <a className="underline" href={XAI_AUP_URL} target="_blank" rel="noreferrer">acceptable-use policy</a>.
          Do not include personal details the question does not need.
        </span>
      </label>
      <label className="mt-2 flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          data-testid="grok-enable"
          checked={form.enabled}
          disabled={locked}
          onChange={(event) => setDraft({ ...form, enabled: event.target.checked })}
        />
        Enable Grok for this company
      </label>
      {turningOn && !locked ? (
        <div className="mt-2">
          <MajorStepUp action="ai.grok" scope={saved.shopId} onGrant={setGrant} idPrefix="grok-enable" />
        </div>
      ) : null}
      <div className="mt-3">
        <Label>Allowed models</Label>
        {saved.catalog.length === 0 ? <p className="mt-1 text-xs text-muted">No Grok model is configured on this server.</p> : null}
        <ul className="mt-1 grid gap-1">
          {saved.catalog.map((id) => (
            <li key={id}>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  data-testid="grok-model"
                  checked={form.modelIds.includes(id)}
                  disabled={locked}
                  onChange={(event) => {
                    const modelIds = event.target.checked
                      ? [...form.modelIds, id]
                      : form.modelIds.filter((item) => item !== id);
                    setDraft({ ...form, modelIds });
                  }}
                />
                {id}
              </label>
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-3 max-w-xs">
        <Label htmlFor="grok-cap">Monthly token cap</Label>
        <Input
          id="grok-cap"
          data-testid="grok-cap"
          inputMode="numeric"
          disabled={locked}
          value={form.monthlyCap ?? ""}
          onChange={(event) => {
            const raw = event.target.value.trim();
            if (!raw) {
              setDraft({ ...form, monthlyCap: null });
              return;
            }
            const n = Number(raw);
            setDraft({ ...form, monthlyCap: Number.isInteger(n) ? n : form.monthlyCap });
          }}
        />
        <p className="mt-1 text-xs text-muted">Blank means no monthly cap. A warning starts at 70%. Grok stops at 90%.</p>
      </div>
      <p className="mt-3 text-xs text-muted" data-testid="grok-usage">
        This month: {saved.monthTokens.toLocaleString()} token{saved.monthTokens === 1 ? "" : "s"}
        {saved.monthlyCap != null ? ` of ${saved.monthlyCap.toLocaleString()} (${pct ?? 0}%)` : ""}.
        {saved.level === "warn" ? " Warning: at least 70% of the cap is used." : ""}
        {saved.level === "block" ? " Grok is blocked at 90% of the cap." : ""}
      </p>
      {saved.keyConfigured ? null : (
        <p className="mt-1 text-xs text-danger">This server has no xAI API key, so Grok cannot answer yet.</p>
      )}
    </form>
  );
}
