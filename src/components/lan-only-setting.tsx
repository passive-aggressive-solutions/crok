import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StepUpButton } from "@/components/step-up-button";
import { getLanOnly, setLanOnly } from "@/lib/lan-only";

/**
 * Install switch on My settings, Security tab: LAN-only mode. Owner only, off by default.
 * Saving asks for the step-up method first. Turning it on from an address outside the list is refused.
 */
export function LanOnlySetting() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["lan-only"], queryFn: () => getLanOnly() });
  const [picked, setPicked] = useState<boolean | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const d = q.data;
  const savedList = (d?.cidrs ?? []).join("\n");
  const value = picked ?? Boolean(d?.enabled);
  const list = text ?? savedList;
  const dirty = (picked != null && picked !== Boolean(d?.enabled)) || (text != null && text.trim() !== savedList.trim());

  const save = useMutation({
    mutationFn: (grantId: string) =>
      setLanOnly({ data: { enabled: value, cidrs: list.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean), grantId } }),
    onSuccess: async (res) => {
      setBad(false);
      setNote(res.enabled ? "LAN-only mode is on." : "LAN-only mode is off.");
      setPicked(null);
      setText(null);
      await qc.invalidateQueries({ queryKey: ["lan-only"] });
    },
    onError: (err) => {
      setBad(true);
      setNote(err instanceof Error ? err.message : "The setting was not saved.");
    },
  });

  if (!d?.canChange) return null;
  return (
    <div className="mt-6 grid gap-2 border-t border-border pt-4" data-testid="lan-only-setting">
      <h3 className="font-display text-lg font-semibold tracking-tight">LAN-only mode</h3>
      <label className="flex w-fit items-center gap-2 text-sm">
        <input
          type="checkbox"
          data-testid="lan-only-toggle"
          checked={value}
          disabled={save.isPending}
          onChange={(e) => setPicked(e.target.checked)}
        />
        <span>Answer only on the local network</span>
      </label>
      <p className="text-sm text-muted">
        On: requests from outside these networks are refused, including the public tunnel. This server&apos;s own
        console always works. To undo from the console, run <code>node scripts/lan-only-recover.mjs --apply</code>, or
        set <code>CROK_LAN_ONLY=off</code> and restart.
      </p>
      <label className="grid w-full max-w-sm gap-1 text-sm">
        <span className="text-muted">Allowed networks, one per line</span>
        <textarea
          data-testid="lan-only-cidrs"
          className="min-h-[6.5rem] w-full rounded-md border border-border bg-raised px-2 py-1 font-mono text-xs"
          value={list}
          rows={Math.min(8, Math.max(3, list.split("\n").length))}
          disabled={save.isPending}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <p className="text-xs text-muted" data-testid="lan-only-you">
        You are on {d.yourAddress || "an unknown address"}: {d.yourAddressInside ? "inside the saved list." : "outside the saved list."}
        {d.forcedOff ? " CROK_LAN_ONLY=off is set on the server, so the mode is forced off." : ""}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <StepUpButton
          label={value ? "Save LAN-only on" : "Save LAN-only off"}
          action="lan_only.set"
          scope={d.scope}
          idPrefix="lan-only"
          ready={dirty}
          busy={save.isPending}
          onGranted={(grantId) => save.mutate(grantId)}
        />
        <button
          type="button"
          className="h-8 rounded-md px-2 text-xs text-muted hover:text-fg"
          disabled={save.isPending}
          onClick={() => setText(d.defaults.join("\n"))}
        >
          Use defaults
        </button>
      </div>
      {note ? <p className={bad ? "text-sm text-danger" : "text-sm text-muted"}>{note}</p> : null}
    </div>
  );
}
