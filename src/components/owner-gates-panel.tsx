import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StepUpButton } from "@/components/step-up-button";
import { Input, Select } from "@/components/ui/input";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { deployScope } from "../../scripts/deploy-approval-core.mjs";
import { mergeScope } from "@/lib/owner-gates-core";
import { approveDeploy, approveMerge, getOwnerGates, type OwnerGateResult } from "@/lib/owner-gates";

const SHA_RE = /^[0-9a-f]{40}$/;

function short(sha: string): string {
  return sha.slice(0, 8);
}

function when(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString() : "";
}

/**
 * Diagnostics > Deploys > Approvals. Software owner only.
 * Merge: pick an open pull request; the approval names its current head commit.
 * Deploy: name a full commit and staging or production. Production needs staging first.
 */
export function OwnerGatesPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["owner-gates"], queryFn: () => getOwnerGates(), retry: false, refetchInterval: 20_000 });
  const [pr, setPr] = useState<number | null>(null);
  const [sha, setSha] = useState("");
  const [target, setTarget] = useState<"staging" | "production">("staging");
  const [message, setMessage] = useState<string | null>(null);

  const done = async (res: OwnerGateResult, grantId: string) => {
    setMessage(majorCommitNote(grantId, res.proof, res.note).text);
    await qc.invalidateQueries({ queryKey: ["owner-gates"] });
  };
  const fail = (err: unknown) => setMessage(err instanceof Error ? err.message : "That approval did not finish. Nothing was changed.");

  const d = q.data;
  const pulls = d && d.allowed ? d.openPulls : [];
  const picked = pulls.find((p) => p.number === pr) ?? null;
  const merge = useMutation({
    mutationFn: (grantId: string) => approveMerge({ data: { pr: picked!.number, headSha: picked!.headSha, grantId } }),
    onSuccess: (res, grantId) => done(res, grantId),
    onError: fail,
  });
  const cleanSha = sha.trim().toLowerCase();
  const deploy = useMutation({
    mutationFn: (grantId: string) => approveDeploy({ data: { sha: cleanSha, target, grantId } }),
    onSuccess: (res, grantId) => done(res, grantId),
    onError: fail,
  });

  if (q.isPending) return <p className="text-sm text-muted">Reading approvals…</p>;
  if (q.isError) return <p className="text-sm text-danger">{q.error instanceof Error ? q.error.message : "Could not read approvals."}</p>;
  if (!d || !d.allowed) return <p className="text-sm text-muted">Approvals are for the software owner account only.</p>;

  const busy = merge.isPending || deploy.isPending;
  return (
    <div className="flex max-w-3xl flex-col gap-3" data-testid="owner-gates">
      {!d.stepUpOn ? (
        <p className="rounded-sm border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
          Step-up is off on this server, so approvals are refused.
        </p>
      ) : null}
      {d.tableError ? <p className="text-sm text-danger">{d.tableError}</p> : null}
      {message ? (
        <p className="rounded-sm border border-border bg-raised px-3 py-2 text-sm" role="status">
          {message}
        </p>
      ) : null}

      <section className="rounded-xl border border-border bg-surface p-3">
        <h2 className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Approve a merge</h2>
        <p className="mt-1 text-xs text-muted">
          The approval names the pull request and its current head commit. A new push needs a new approval.
          {d.statusTokenSet ? "" : " The Forgejo status token is not set, so the approval is recorded but not posted."}
        </p>
        {!d.readTokenSet ? <p className="mt-2 text-sm text-muted">The Forgejo read token is not set, so open pull requests cannot be listed.</p> : null}
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 text-xs text-muted">
            Pull request
            <Select
              className="mt-1"
              value={pr ?? ""}
              onChange={(e) => setPr(e.target.value ? Number(e.target.value) : null)}
              data-testid="owner-gates-pr"
            >
              <option value="">Pick an open pull request</option>
              {pulls.map((p) => (
                <option key={p.number} value={p.number}>
                  #{p.number} at {short(p.headSha)}: {p.title}
                </option>
              ))}
            </Select>
          </label>
          <StepUpButton
            label="Approve merge"
            action="merge.approve"
            scope={picked ? mergeScope(picked.number, picked.headSha) : ""}
            idPrefix="owner-gates-merge"
            ready={Boolean(picked) && d.stepUpOn}
            busy={busy}
            onGranted={(grantId) => merge.mutate(grantId)}
          />
        </div>
        {d.merges.length ? (
          <ul className="mt-3 space-y-1 text-xs">
            {d.merges.slice(0, 8).map((m) => (
              <li key={m.id} className="flex flex-wrap gap-x-2 text-muted">
                <span className="font-mono text-fg">#{m.pr} @ {short(m.headSha)}</span>
                <span>{when(m.approvedAt)}</span>
                <span>{m.method}</span>
                <span>{m.statusPosted ? "status posted" : "status not posted"}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="rounded-xl border border-border bg-surface p-3">
        <h2 className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">Approve a deploy</h2>
        <p className="mt-1 text-xs text-muted">
          Name the full commit. Production needs a staging approval and a healthy staging check for the same commit.
          {d.deployApprovalRequired ? " Production refuses a package without this approval." : " Production does not require this approval yet."}
        </p>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-[2] text-xs text-muted">
            Commit (40 characters)
            <Input
              className="mt-1 font-mono"
              value={sha}
              onChange={(e) => setSha(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              maxLength={40}
              data-testid="owner-gates-sha"
            />
          </label>
          <label className="w-36 text-xs text-muted">
            Target
            <Select
              className="mt-1"
              value={target}
              onChange={(e) => setTarget(e.target.value === "production" ? "production" : "staging")}
              data-testid="owner-gates-target"
            >
              <option value="staging">Staging</option>
              <option value="production">Production</option>
            </Select>
          </label>
          <StepUpButton
            label="Approve deploy"
            action="deploy.approve"
            scope={SHA_RE.test(cleanSha) ? deployScope(target, cleanSha) : ""}
            idPrefix="owner-gates-deploy"
            ready={SHA_RE.test(cleanSha) && d.stepUpOn}
            busy={busy}
            onGranted={(grantId) => deploy.mutate(grantId)}
          />
        </div>
        {d.healthyStagingShas.length ? (
          <p className="mt-2 text-xs text-muted">
            Healthy on staging: <span className="font-mono">{d.healthyStagingShas.map(short).join(", ")}</span>
          </p>
        ) : null}
        {d.deploys.length ? (
          <ul className="mt-3 space-y-1 text-xs">
            {d.deploys.slice(0, 8).map((a) => (
              <li key={a.id} className="flex flex-wrap gap-x-2 text-muted">
                <span className="font-mono text-fg">{short(a.sha)}</span>
                <span>{a.target === "production" ? "Production" : "Staging"}</span>
                <span>{when(a.approvedAt)}</span>
                <span>{a.method}</span>
                <span>{a.usedAt ? `used ${when(a.usedAt)}` : "unused"}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
