import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { StepUpButton } from "@/components/step-up-button";
import { Select } from "@/components/ui/input";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import {
  AUTONOMY_HINTS,
  AUTONOMY_LABELS,
  AUTONOMY_LEVELS,
  CATEGORY_LABELS,
  INSTALL_DEFAULT_KEY,
  OWNER_CATEGORIES,
  autonomyScope,
  settingFor,
  type AutonomyLevel,
  type OwnerCategory,
} from "@/lib/coder-autonomy-core";
import { getCoderAutonomy, setCoderAutonomy } from "@/lib/coder-autonomy";

/**
 * Diagnostics > Deploys > Approvals > Coder autonomy. Software owner only.
 * Pick a company (or the install default), a level, and the categories that always need owner approval.
 * Saving asks for a passkey.
 */
export function CoderAutonomyPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["coder-autonomy"], queryFn: () => getCoderAutonomy(), retry: false });
  const [key, setKey] = useState(INSTALL_DEFAULT_KEY);
  const [level, setLevel] = useState<AutonomyLevel>(1);
  const [cats, setCats] = useState<OwnerCategory[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  const d = q.data;
  const rows = d && d.allowed ? d.rows : [];
  useEffect(() => {
    const s = settingFor(rows, key === INSTALL_DEFAULT_KEY ? "" : key);
    setLevel(s.level);
    setCats(s.ownerCategories);
    // Load the saved values when the company or the saved rows change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, JSON.stringify(rows)]);

  const save = useMutation({
    mutationFn: (grantId: string) => setCoderAutonomy({ data: { companyKey: key, level, categories: cats, grantId } }),
    onSuccess: async (res, grantId) => {
      setMessage(majorCommitNote(grantId, res.proof, res.note).text);
      await qc.invalidateQueries({ queryKey: ["coder-autonomy"] });
    },
    onError: (err: unknown) => setMessage(err instanceof Error ? err.message : "That change did not finish. Nothing was changed."),
  });

  if (q.isPending) return <p className="text-sm text-muted">Reading coder autonomy…</p>;
  if (q.isError) return <p className="text-sm text-danger">{q.error instanceof Error ? q.error.message : "Could not read coder autonomy."}</p>;
  if (!d || !d.allowed) return null;

  const own = rows.find((r) => r.companyKey === key);
  const inherits = key !== INSTALL_DEFAULT_KEY && !own;
  const toggle = (c: OwnerCategory) => setCats((now) => (now.includes(c) ? now.filter((x) => x !== c) : OWNER_CATEGORIES.filter((x) => x === c || now.includes(x))));

  return (
    <section className="max-w-3xl rounded-xl border border-border bg-surface p-3" data-testid="coder-autonomy">
      <h2 className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Coder autonomy</h2>
      <p className="mt-1 text-xs text-muted">
        How far the coder may take a change on its own. A job never goes past the role of the person who queued it, and never deploys to production.
      </p>
      {d.tableError ? <p className="mt-2 text-sm text-danger">{d.tableError}</p> : null}
      {!d.stepUpOn ? <p className="mt-2 text-sm text-danger">Step-up is off on this server, so changes are refused.</p> : null}
      {message ? (
        <p className="mt-2 rounded-sm border border-border bg-raised px-3 py-2 text-sm" role="status">
          {message}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 text-xs text-muted">
          Company
          <Select className="mt-1" value={key} onChange={(e) => setKey(e.target.value || INSTALL_DEFAULT_KEY)} data-testid="coder-autonomy-company">
            <option value={INSTALL_DEFAULT_KEY}>Install default (every company without its own)</option>
            {d.companies.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="min-w-0 flex-1 text-xs text-muted">
          Level
          <Select className="mt-1" value={level} onChange={(e) => setLevel(Number(e.target.value) as AutonomyLevel)} data-testid="coder-autonomy-level">
            {AUTONOMY_LEVELS.map((l) => (
              <option key={l} value={l}>
                {l}: {AUTONOMY_LABELS[l]}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <p className="mt-1 text-xs text-muted">
        {AUTONOMY_HINTS[level]}
        {inherits ? " This company uses the install default until you save its own." : ""}
      </p>
      <fieldset className="mt-2">
        <legend className="text-xs text-muted">Always needs owner approval when a change touches</legend>
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {OWNER_CATEGORIES.map((c) => (
            <label key={c} className="flex items-center gap-1 text-xs">
              <input type="checkbox" checked={cats.includes(c)} onChange={() => toggle(c)} data-testid={`coder-autonomy-cat-${c}`} />
              {CATEGORY_LABELS[c]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="mt-2">
        <StepUpButton
          label="Save autonomy"
          action="coder.autonomy"
          scope={autonomyScope(key, level, cats)}
          idPrefix="coder-autonomy"
          ready={d.stepUpOn && !d.tableError}
          busy={save.isPending}
          onGranted={(grantId) => save.mutate(grantId)}
        />
      </div>
      {own?.updatedAt ? (
        <p className="mt-2 text-xs text-muted">
          Saved {new Date(own.updatedAt).toLocaleString()} with {own.method}.
        </p>
      ) : null}
    </section>
  );
}
