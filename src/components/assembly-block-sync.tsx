import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MajorStepUp } from "@/components/major-step-up";
import { majorCommitNote } from "@/lib/auth/mfa-methods-core";
import { Button } from "@/components/ui/button";
import {
  applyAssemblyBlockPreview,
  assemblyBlockJobStatus,
  discardAssemblyBlockPreview,
  finishAssemblyBlockUpload,
  latestAssemblyBlockPreview,
  putAssemblyBlockChunk,
  startAssemblyBlockUpload,
} from "@/lib/assembly-block";
import {
  ASSEMBLY_BLOCK_POLL_MS,
  assemblyBlockProgress,
  assemblyDraftApplyNote,
  nextAssemblySync,
  type AssemblySyncStep,
} from "@/lib/assembly-block-sync-core";
import {
  blockTypeCountText,
  blockTypeMatchSummary,
  emptyAssemblyGroups,
  nameList,
  type BlockPlan,
  type BlockPlanAssembly,
} from "@/lib/assembly-block-sheet";
import { ESTIMATING_MAX_BYTES } from "@/lib/estimating-workbook-core";

const CHUNK = 1_200_000;

async function chunkBase64(file: File, start: number, end: number): Promise<string> {
  const bytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
  let raw = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(raw);
}

function messageOf(err: unknown): string {
  return err instanceof Error && err.message.trim() ? err.message : "Could not read that workbook.";
}

function assemblyCounts(row: BlockPlanAssembly): { matched: number; unmatched: number } {
  return {
    matched: row.matchedCount ?? 0,
    unmatched: row.unmatchedCount ?? row.missingMembers.length,
  };
}

/** Upload the estimating sheet, review block changes, then confirm with the step-up method. */
export function AssemblyBlockSync({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const [trackedId, setTrackedId] = useState<string | null>(null);
  const [ignoredId, setIgnoredId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [ask, setAsk] = useState(false);

  const latest = useQuery({
    queryKey: ["assembly-block-latest"],
    queryFn: () => latestAssemblyBlockPreview(),
    enabled: canEdit,
  });

  const latestId = latest.data && latest.data.id !== ignoredId ? latest.data.id : null;
  const id = trackedId ?? latestId;

  const job = useQuery({
    queryKey: ["assembly-block-job", id],
    queryFn: () => assemblyBlockJobStatus({ data: { id: id ?? "" } }),
    enabled: Boolean(id),
    refetchInterval: (query) => (query.state.data?.state === "running" ? ASSEMBLY_BLOCK_POLL_MS : false),
  });

  const step: AssemblySyncStep | null = !id
    ? null
    : job.isError
      ? nextAssemblySync(undefined, job.error)
      : job.isSuccess
        ? nextAssemblySync(job.data)
        : null;

  const upload = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > ESTIMATING_MAX_BYTES) throw new Error("That workbook is too large to import.");
      const total = Math.max(1, Math.ceil(file.size / CHUNK));
      const started = await startAssemblyBlockUpload({ data: { filename: file.name, totalChunks: total } });
      if (!started?.id) throw new Error("Could not read that workbook.");
      for (let seq = 0; seq < total; seq += 1) {
        setSending(`Sending ${seq + 1} of ${total}…`);
        const base64 = await chunkBase64(file, seq * CHUNK, Math.min(file.size, (seq + 1) * CHUNK));
        await putAssemblyBlockChunk({
          data: { id: started.id, seq, total, filename: file.name, base64 },
        });
      }
      setSending("Reading blocks…");
      const finished = await finishAssemblyBlockUpload({ data: { id: started.id } });
      const opened = nextAssemblySync(finished);
      if (opened.kind === "error") throw new Error(opened.message);
      return opened.id;
    },
    onSuccess: (nextId) => {
      setSending(null);
      setError(null);
      setNote(null);
      setAsk(false);
      setIgnoredId(null);
      setTrackedId(nextId);
    },
    onError: (err) => {
      setSending(null);
      setError(messageOf(err));
    },
  });

  const apply = useMutation({
    mutationFn: (grantId: string) => applyAssemblyBlockPreview({ data: { id: id ?? "", grantId } }),
    onSuccess: (result) => {
      const noted = majorCommitNote(
        id,
        result?.proof,
        assemblyDraftApplyNote({
          draftLines: Number(result?.draftLines) || 0,
          publishedSkipped: Number(result?.publishedSkipped) || 0,
          descriptions: Number(result?.descriptions) || 0,
          lineDescriptions: Number(result?.lineDescriptions) || 0,
          partDescriptions: Number(result?.partDescriptions) || 0,
          partLines: Number(result?.partLines) || 0,
        }),
      );
      setAsk(false);
      setTrackedId(null);
      setIgnoredId(id);
      setNote(noted.text);
      if (!noted.ok) setError(noted.text);
      else setError(null);
      void qc.invalidateQueries({ queryKey: ["assembly-block-latest"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not apply the blocks."),
  });

  const discard = useMutation({
    mutationFn: () => discardAssemblyBlockPreview({ data: { id: id ?? "" } }),
    onSuccess: () => {
      setAsk(false);
      setTrackedId(null);
      setIgnoredId(id);
      setNote("Preview discarded.");
      setError(null);
      void qc.invalidateQueries({ queryKey: ["assembly-block-latest"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not discard the preview."),
  });

  if (!canEdit) return null;
  const resumed = latest.data?.state === "ready" && latest.data.id === id ? latest.data.plan : null;
  const plan: BlockPlan | null = step?.kind === "error" ? null : step?.kind === "ready" ? step.plan : resumed;
  const matched = plan?.assemblies.reduce((sum, row) => sum + assemblyCounts(row).matched, 0) ?? 0;
  const unmatched = plan?.assemblies.reduce((sum, row) => sum + assemblyCounts(row).unmatched, 0) ?? 0;
  const emptyGroups = plan ? emptyAssemblyGroups(plan) : { dashes: [], noMembers: [], noMatch: [] };
  const liveError =
    error ??
    (latest.isError ? messageOf(latest.error) : null) ??
    (step?.kind === "error" ? step.message : null);
  const progress =
    sending ??
    (step?.kind === "wait" ? assemblyBlockProgress(step.sheetsDone, step.sheetsTotal) : null) ??
    (id && !plan && !liveError ? "Reading the workbook…" : null);

  return (
    <div className="mb-3 rounded-md border border-border p-3" data-testid="assembly-block-sync">
      <p className="text-sm font-medium">Sync assembly blocks from sheet</p>
      <p className="mt-1 text-xs text-muted">
        The sheet sets each block's MISC. A part can take the shop rate in one block and none in another.
      </p>
      <input
        className="mt-2 block text-xs"
        type="file"
        accept=".xlsx"
        aria-label="Estimating workbook"
        data-testid="assembly-block-file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) upload.mutate(file);
        }}
      />
      {progress ? (
        <p className="mt-1 text-xs text-muted" role="status" data-testid="assembly-block-progress">
          {progress}
        </p>
      ) : null}
      {liveError ? (
        <p className="mt-1 text-xs text-danger" role="alert" data-testid="assembly-block-error">
          {liveError}
        </p>
      ) : null}
      {note ? <p className="mt-1 text-xs text-muted">{note}</p> : null}
      {plan ? (
        <div className="mt-2 flex max-h-[22rem] flex-col overflow-hidden text-xs" data-testid="assembly-block-preview">
          <div className="shrink-0 border-b border-border bg-surface pb-2" data-testid="assembly-block-actions">
            <p data-testid="assembly-block-summary">
              {plan.assemblies.length} assemblies. {matched} members matched. {unmatched} unmatched.
            </p>
            <p data-testid="assembly-block-modes">
              {plan.assemblies.reduce((sum, row) => sum + row.blocks.filter((block) => block.mode === "zero").length, 0)} blocks at 0%.{" "}
              {plan.assemblies.reduce((sum, row) => sum + row.blocks.filter((block) => block.mode === "shop").length, 0)} blocks at the shop rate.
            </p>
            {ask ? (
              <MajorStepUp
                action="assembly.blocks"
                scope={id ?? ""}
                idPrefix="assembly-blocks"
                onGrant={(grantId) => {
                  if (grantId && id) apply.mutate(grantId);
                }}
              />
            ) : (
              <div className="mt-2 flex flex-wrap gap-2">
                <Button type="button" disabled={!plan.assemblies.length || apply.isPending} onClick={() => setAsk(true)}>
                  Apply to drafts
                </Button>
                <Button type="button" variant="secondary" disabled={discard.isPending} onClick={() => discard.mutate()}>
                  Discard preview
                </Button>
              </div>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-auto pt-2">
          <div data-testid="assembly-block-type-counts">
            {blockTypeMatchSummary(plan).map((row) => (
              <p
                key={row.typeName}
                className={row.matched === 0 && row.unmatched > 0 ? "text-danger" : undefined}
                data-testid="assembly-block-type-count"
              >
                {blockTypeCountText(row)}
              </p>
            ))}
          </div>
          {emptyGroups.dashes.length ? (
            <p data-testid="assembly-block-empty-dashes">
              {emptyGroups.dashes.length === 1
                ? `${emptyGroups.dashes[0]} has no part numbers on the sheet (rows are -).`
                : `${emptyGroups.dashes.length} assemblies have no part numbers on the sheet (rows are -): ${nameList(emptyGroups.dashes)}.`}
            </p>
          ) : null}
          {emptyGroups.noMembers.length ? (
            <p data-testid="assembly-block-empty-catalog">
              {emptyGroups.noMembers.length === 1
                ? `${emptyGroups.noMembers[0]} has no sub-parts in the catalog, so the sheet cannot assign members.`
                : `${emptyGroups.noMembers.length} assemblies have no sub-parts in the catalog, so the sheet cannot assign members: ${nameList(emptyGroups.noMembers)}.`}
            </p>
          ) : null}
          {emptyGroups.noMatch.length ? (
            <p className="text-danger" data-testid="assembly-block-empty-warning">
              {emptyGroups.noMatch.length === 1
                ? `${emptyGroups.noMatch[0]} has sub-parts, and no part row matched.`
                : `${emptyGroups.noMatch.length} assemblies have sub-parts, and no part row matched: ${nameList(emptyGroups.noMatch)}.`}
            </p>
          ) : null}
          <div className="mt-2">
            {plan.assemblies.map((row) => {
              const counts = assemblyCounts(row);
              return (
                <div key={row.assemblyId} className="mt-2">
                  <p className="font-medium">{row.name}</p>
                  <p>
                    {counts.matched} matched, {counts.unmatched} unmatched
                    {counts.matched === 0 ? " · no members matched" : ""}
                  </p>
                  {row.blocks.map((block, index) => (
                    <div key={`${block.name}-${index}`}>
                      <p>
                        {block.name}: {block.mode === "shop" ? "shop rate" : block.mode === "zero" ? "0%" : `${Math.round((block.pct ?? 0) * 1000) / 10}%`} · {block.parts.length} matched
                        {(block.unmatchedParts?.length ?? 0) === 0 ? "" : `, ${block.unmatchedParts?.length} unmatched`}
                        {(block.blankParts ?? 0) > 0 && block.parts.length === 0 && (block.unmatchedParts?.length ?? 0) === 0
                          ? " · no parts on the sheet (all rows are -)"
                          : ""}
                      </p>
                      {block.unmatchedParts?.length ? (
                        <p className="text-danger" data-testid="assembly-block-unmatched-parts">
                          Unmatched in {block.name}: {block.unmatchedParts.join(", ")}
                        </p>
                      ) : null}
                    </div>
                  ))}
                  {row.unknownParts.length ? <p>Unknown parts: {row.unknownParts.join(", ")}</p> : null}
                  {row.missingMembers.length ? <p>Not on the sheet: {row.missingMembers.join(", ")}</p> : null}
                  {row.keptManual?.length ? (
                    <p data-testid="assembly-block-manual-kept">
                      Manual sub-parts kept: {row.keptManual.join(", ")}. Applying does not remove them.
                    </p>
                  ) : null}
                  {row.skippedLocked?.length ? (
                    <p data-testid="assembly-block-skip-locked">
                      Locked blocks left as they are: {row.skippedLocked.join(", ")}.
                    </p>
                  ) : null}
                  {row.skippedManual?.length ? (
                    <p data-testid="assembly-block-skip-manual">
                      Manual blocks left as they are: {row.skippedManual.join(", ")}.
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
          {plan.junkTabs?.length ? (
            <p className="mt-2 text-danger" data-testid="assembly-block-junk">
              Skipped junk tabs named with one letter: {plan.junkTabs.join(", ")}
            </p>
          ) : null}
          {(plan.singleLetterNames ?? 0) > 0 ? (
            <p className="mt-2" data-testid="assembly-block-letter-l">
              {plan.singleLetterNames} catalog descriptions are the letter L, saved from a roll-up link. Apply writes the description from the assembly tab when that cell has one. A description that is already filled in stays as stored.
            </p>
          ) : null}
          {plan.templateTabs?.length ? (
            <p className="mt-2" data-testid="assembly-block-template">
              Skipped template sheets: {plan.templateTabs.join(", ")}. A master sheet is not applied.
            </p>
          ) : null}
          {plan.rollupTabs?.length ? (
            <p className="mt-2" data-testid="assembly-block-rollup">
              Skipped roll-up sheets: {plan.rollupTabs.join(", ")}. The link column shows L and is not an assembly.
            </p>
          ) : null}
          {plan.unmatchedTabs.length ? <p className="mt-2">Unmatched tabs: {plan.unmatchedTabs.join(", ")}</p> : null}
          {plan.skippedTabs.length ? <p>Skipped tabs with no part blocks: {plan.skippedTabs.length}</p> : null}
          {plan.unknownRates.length ? (
            <p>Rates left unread: {plan.unknownRates.map((row) => `${row.tab} ${row.block}`).join(", ")}</p>
          ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
