import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, Plus, Trash2, Unlock } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { useAssistantPage } from "@/components/assistant-panel";
import { BidPacketPanel } from "@/components/bid-packet";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { canLockAssemblies, myAccess } from "@/lib/access";
import { cn } from "@/lib/cn";
import { listDocuments } from "@/lib/ingest";
import { ESTIMATE_CREATE_REQUIRED } from "@/lib/estimate-due";
import { createJob } from "@/lib/jobs";
import {
  decideBid,
  deleteIndustry,
  deleteScoreCard,
  listIndustries,
  listScoreCards,
  openPacketScore,
  saveBidReview,
  setIndustryLock,
  setScoreCardLock,
  upsertIndustry,
  upsertScoreCard,
  type BidReview,
  type ScoreCard,
  type ScoreLine,
} from "@/lib/scorecards";
import { DesktopBestBanner } from "@/components/desktop-best-banner";

export const Route = createFileRoute("/scorecards")({ component: ScorecardsPage });

function ScorecardsPage() {
  useAssistantPage({});
  const qc = useQueryClient();
  const accessQ = useQuery({ queryKey: ["my-access"], queryFn: () => myAccess() });
  const canLock = canLockAssemblies(accessQ.data?.role ?? "viewer", accessQ.data?.access ?? {});
  const [industryId, setIndustryId] = useState<number | null>(null);
  const [cardId, setCardId] = useState<number | null>(null);
  const [newIndustry, setNewIndustry] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<BidReview | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const seenDoc = useRef("");

  const indQ = useQuery({
    queryKey: ["industries"],
    queryFn: () => listIndustries(),
  });
  const industries = indQ.data ?? [];
  const activeIndustry = industries.find((i) => i.id === industryId) ?? industries[0];
  const activeId = activeIndustry?.id ?? 0;

  const cardsQ = useQuery({
    queryKey: ["score-cards", activeId],
    queryFn: () => listScoreCards({ data: { industryId: activeId } }),
    enabled: activeId > 0,
  });
  const cards = cardsQ.data ?? [];
  const activeCard = cards.find((c) => c.id === cardId) ?? cards[0] ?? null;

  const saveIndustry = useMutation({
    mutationFn: () => upsertIndustry({ data: { name: newIndustry } }),
    onSuccess: (rows) => {
      const created = rows.find((r) => r.name === newIndustry.trim());
      qc.setQueryData(["industries"], rows);
      setNewIndustry("");
      setError(null);
      if (created) setIndustryId(created.id);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save industry"),
  });
  const lockIndustry = useMutation({
    mutationFn: (p: { id: number; locked: boolean }) => setIndustryLock({ data: p }),
    onSuccess: (rows) => qc.setQueryData(["industries"], rows),
    onError: (err) => setError(err instanceof Error ? err.message : "Lock failed"),
  });
  const delIndustry = useMutation({
    mutationFn: (id: number) => deleteIndustry({ data: { id } }),
    onSuccess: (rows) => {
      qc.setQueryData(["industries"], rows);
      setIndustryId(null);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not delete"),
  });
  const lockCard = useMutation({
    mutationFn: (p: { id: number; locked: boolean }) => setScoreCardLock({ data: p }),
    onSuccess: (rows) => {
      void qc.invalidateQueries({ queryKey: ["score-cards"] });
      qc.setQueryData(["score-cards", activeId], rows);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Lock failed"),
  });
  const delCard = useMutation({
    mutationFn: (id: number) => deleteScoreCard({ data: { id } }),
    onSuccess: () => {
      setCardId(null);
      void qc.invalidateQueries({ queryKey: ["score-cards"] });
      void qc.invalidateQueries({ queryKey: ["industries"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not delete"),
  });

  const openPacket = useMutation({
    mutationFn: (documentId: number) => openPacketScore({ data: { documentId } }),
    onSuccess: (row, documentId) => {
      setReview(row);
      setOpenId(documentId);
      setError(null);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not open the score card"),
  });
  const bidDocs = useQuery({
    queryKey: ["documents", "bid"],
    queryFn: () => listDocuments({ data: { kind: "bid" } }),
    refetchInterval: 8000,
    enabled: openId != null,
  });
  useEffect(() => {
    const doc = (bidDocs.data ?? []).find((d) => d.id === openId);
    if (!doc || openId == null) return;
    if (doc.status !== "extracted" && doc.status !== "rejected") return;
    const mark = `${doc.id}:${doc.status}:${doc.facts.overall ?? ""}:${doc.ocrText}`;
    if (mark === seenDoc.current) return;
    seenDoc.current = mark;
    openPacket.mutate(openId);
  }, [bidDocs.data, openId]);

  return (
    <AppShell fill>
      <DesktopBestBanner screen="scorecards" />
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
        <div>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            Ingest a potential bid, then score it. The score decides whether you complete an estimate or pass.
          </p>
        </div>
        <BidPacketPanel
          selectedId={openId}
          industryId={activeIndustry?.id ?? null}
          cardId={activeCard?.id ?? null}
          onOpen={(id) => openPacket.mutate(id)}
        />
        {review ? (
          <PacketScore
            key={`${review.id}-${review.status}-${review.overall}-${review.matched?.length ?? 0}-${review.gaps?.length ?? 0}`}
            review={review}
            onChange={setReview}
          />
        ) : null}
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        <div className="grid min-h-[32rem] shrink-0 gap-3 lg:grid-cols-[16rem_16rem_minmax(0,1fr)]">
          <section data-help="score-industry" className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-surface">
            <div className="flex items-center justify-between border-b border-border px-3 py-2">
              <h2 className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">Industry</h2>
            </div>
            <ul className="min-h-0 flex-1 overflow-auto">
              {industries.map((i) => (
                <li key={i.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setIndustryId(i.id);
                      setCardId(null);
                    }}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm",
                      i.id === activeId ? "bg-raised text-fg" : "text-muted hover:text-fg",
                    )}
                  >
                    <span className="min-w-0 truncate">
                      {i.locked ? <Lock className="mr-1 inline size-3 text-muted" /> : null}
                      {i.name}
                    </span>
                    <span className="font-mono text-[10px] text-subtle">{i.cards}</span>
                  </button>
                </li>
              ))}
            </ul>
            <form
              className="flex gap-1 border-t border-border p-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newIndustry.trim()) return;
                saveIndustry.mutate();
              }}
            >
              <Input
                value={newIndustry}
                onChange={(e) => setNewIndustry(e.target.value)}
                placeholder="New industry"
                className="h-8 text-xs"
              />
              <Button type="submit" size="sm" className="h-8" disabled={!newIndustry.trim()}>
                <Plus className="size-3.5" />
              </Button>
            </form>
            {activeIndustry ? (
              <div className="flex gap-1 border-t border-border p-2">
                {canLock ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="h-8"
                    onClick={() =>
                      lockIndustry.mutate({ id: activeIndustry.id, locked: !activeIndustry.locked })
                    }
                  >
                    {activeIndustry.locked ? <Unlock className="size-3.5" /> : <Lock className="size-3.5" />}
                    {activeIndustry.locked ? "Unlock" : "Lock"}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-8"
                  disabled={activeIndustry.locked}
                  onClick={() => delIndustry.mutate(activeIndustry.id)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            ) : null}
          </section>

          <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-surface">
            <div className="flex items-center justify-between border-b border-border px-3 py-2">
              <h2 className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">Cards</h2>
              {activeIndustry && !activeIndustry.locked ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7"
                  onClick={() =>
                    upsertScoreCard({
                      data: {
                        industryId: activeIndustry.id,
                        name: "New score card",
                        description: "",
                        lines: [
                          { name: "Completeness", weight: 20 },
                          { name: "Spec alignment", weight: 20 },
                          { name: "Quantity confidence", weight: 20 },
                          { name: "Labor hours", weight: 15 },
                          { name: "Risk", weight: 15 },
                          { name: "Margin", weight: 10 },
                        ],
                      },
                    }).then(() => void qc.invalidateQueries({ queryKey: ["score-cards"] }))
                  }
                >
                  <Plus className="size-3.5" />
                </Button>
              ) : null}
            </div>
            <ul className="min-h-0 flex-1 overflow-auto">
              {cards.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => setCardId(c.id)}
                    className={cn(
                      "flex w-full items-start justify-between gap-2 px-3 py-2 text-left text-sm",
                      c.id === activeCard?.id ? "bg-raised text-fg" : "text-muted hover:text-fg",
                    )}
                  >
                    <span className="min-w-0">
                      {c.locked ? <Lock className="mr-1 inline size-3 text-muted" /> : null}
                      {c.name}
                      <span className="mt-0.5 block truncate text-[11px] text-subtle">{c.description}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {activeCard ? (
              <div className="flex gap-1 border-t border-border p-2">
                {canLock ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="h-8"
                    onClick={() => lockCard.mutate({ id: activeCard.id, locked: !activeCard.locked })}
                  >
                    {activeCard.locked ? <Unlock className="size-3.5" /> : <Lock className="size-3.5" />}
                    {activeCard.locked ? "Unlock" : "Lock"}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-8"
                  disabled={activeCard.locked}
                  onClick={() => delCard.mutate(activeCard.id)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            ) : null}
          </section>

          <section className="min-h-0 overflow-auto rounded-xl border border-border bg-surface p-4" data-help="score-editor">
            {activeCard ? (
              <CardEditor
                key={activeCard.id}
                card={activeCard}
                onSaved={() => void qc.invalidateQueries({ queryKey: ["score-cards"] })}
                onError={setError}
              />
            ) : (
              <p className="text-sm text-muted">Pick an industry, then a score card.</p>
            )}
            <p className="mt-6 text-xs text-muted">
              The cards below are the shop standard. A bid uses one of them. The score, not the packet, decides estimate or pass.
            </p>
          </section>
        </div>
      </div>
    </AppShell>
  );
}

function PacketScore({ review, onChange }: { review: BidReview; onChange: (row: BidReview) => void }) {
  const [scores, setScores] = useState(review.scores);
  const [bidDue, setBidDue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const decided = review.status === "estimated" || review.status === "passed";
  const weight = scores.reduce((sum, line) => sum + line.weight, 0) || 1;
  const overall = scores.reduce((sum, line) => sum + line.score * line.weight, 0) / weight;
  const found = review.matched ?? [];
  const missing = review.gaps ?? [];
  const matched =
    found.length > 0
      ? found
      : scores.filter((line) => line.score >= 7).map((line) => (line.notes ? `${line.name}: ${line.notes}` : line.name));
  const gaps =
    missing.length > 0
      ? missing
      : scores.filter((line) => line.score <= 4).map((line) => (line.notes ? `${line.name}: ${line.notes}` : `${line.name}: not supported`));
  const save = useMutation({
    mutationFn: () =>
      saveBidReview({
        data: {
          id: review.id,
          scores: scores.map((line) => ({ lineId: line.lineId, score: line.score, notes: line.notes })),
        },
      }),
    onSuccess: (row) => {
      setError(null);
      onChange(row);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save the score"),
  });
  const decide = useMutation({
    mutationFn: async (decision: "estimate" | "pass") => {
      await saveBidReview({
        data: {
          id: review.id,
          scores: scores.map((line) => ({ lineId: line.lineId, score: line.score, notes: line.notes })),
        },
      });
      if (decision === "pass") return decideBid({ data: { id: review.id, decision: "pass" } });
      if (!bidDue) throw new Error(ESTIMATE_CREATE_REQUIRED);
      const job = await createJob({
        data: {
          name: review.title || review.jobName || "Bid",
          client: review.client,
          description: `${review.industryName} · ${review.cardName}`,
          bidDue,
        },
      });
      return decideBid({ data: { id: review.id, decision: "estimate", ref: job.number } });
    },
    onSuccess: (row) => {
      setError(null);
      onChange(row);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not close the bid"),
  });

  return (
    <section className="shrink-0 rounded-xl border border-border bg-surface p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
            {review.industryName} · {review.cardName}
          </p>
          <h2 className="font-display text-lg font-semibold">{review.title || review.jobName || "Bid"}</h2>
          {review.client ? <p className="text-sm text-muted">{review.client}</p> : null}
        </div>
        <p className="font-mono text-2xl tabular-nums">
          {overall.toFixed(1)}
          <span className="text-sm text-muted"> / 10</span>
        </p>
      </div>
      <ul className="mt-3 space-y-2">
        {scores.map((line, i) => (
          <li key={line.lineId} className="grid grid-cols-[minmax(0,1fr)_5rem_3rem] items-center gap-2">
            <span className="min-w-0">
              <span className="block truncate text-sm">{line.name}</span>
              {line.notes ? <span className="block truncate text-[11px] text-muted">{line.notes}</span> : null}
            </span>
            <span className="text-right font-mono text-[11px] text-muted">w {line.weight}</span>
            <Input
              inputMode="numeric"
              disabled={decided}
              value={String(line.score)}
              onChange={(e) => {
                const score = Math.min(10, Math.max(0, Number(e.target.value) || 0));
                setScores((prev) => prev.map((row, j) => (j === i ? { ...row, score } : row)));
              }}
              className="h-8 text-xs"
              aria-label={`${line.name} score`}
            />
          </li>
        ))}
      </ul>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <div className="rounded-lg border border-border bg-raised p-3">
          <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-ok">Matched</p>
          {matched.length ? (
            <ul className="mt-2 space-y-1.5 text-sm">
              {matched.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-muted">Nothing in the packet supported this card yet.</p>
          )}
        </div>
        <div className="rounded-lg border border-border bg-raised p-3">
          <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-warn">Mismatches</p>
          {gaps.length ? (
            <ul className="mt-2 space-y-1.5 text-sm">
              {gaps.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-muted">No missing or conflicting items on this card.</p>
          )}
        </div>
      </div>
      {error ? <p className="mt-2 text-sm text-danger">{error}</p> : null}
      {review.status === "estimated" && review.jobNumber ? (
        <p className="mt-3 text-sm">
          Estimate{" "}
          <Link to="/jobs/$ref" params={{ ref: review.jobNumber }} className="underline-offset-4 hover:underline">
            {review.jobNumber}
          </Link>
        </p>
      ) : review.status === "passed" ? (
        <p className="mt-3 text-sm text-muted">Passed. No estimate.</p>
      ) : (
        <div className="mt-3 grid gap-2" data-help="score-decide">
          <div className="grid max-w-xs gap-1">
            <Label htmlFor={`score-due-${review.id}`}>This Estimate Due Date</Label>
            <Input
              id={`score-due-${review.id}`}
              type="date"
              value={bidDue}
              disabled={decided}
              onChange={(e) => setBidDue(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="secondary" disabled={save.isPending} onClick={() => save.mutate()}>
            Save score
          </Button>
          <Button type="button" size="sm" disabled={decide.isPending} onClick={() => decide.mutate("estimate")}>
            Complete estimate
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={decide.isPending} onClick={() => decide.mutate("pass")}>
            Pass
          </Button>
          </div>
        </div>
      )}
    </section>
  );
}

function linesSnap(lines: ScoreLine[]) {
  return JSON.stringify(
    lines.map((l) => ({ name: l.name, weight: Number(l.weight) || 0, notes: l.notes || "" })),
  );
}

function CardEditor({
  card,
  onSaved,
  onError,
}: {
  card: ScoreCard;
  onSaved: () => void;
  onError: (s: string | null) => void;
}) {
  const [name, setName] = useState(card.name);
  const [description, setDescription] = useState(card.description);
  const [lines, setLines] = useState<ScoreLine[]>(card.lines);
  const locked = card.locked;
  const total = useMemo(() => lines.reduce((a, l) => a + l.weight, 0), [lines]);
  const dirty =
    name !== card.name ||
    description !== card.description ||
    linesSnap(lines) !== linesSnap(card.lines);
  const canSave = dirty && !locked && Boolean(name.trim());

  const save = useMutation({
    mutationFn: () =>
      upsertScoreCard({
        data: {
          id: card.id,
          industryId: card.industryId,
          name,
          description,
          lines: lines.map((l) => ({ name: l.name, weight: l.weight, notes: l.notes })),
        },
      }),
    onSuccess: () => {
      onError(null);
      onSaved();
    },
    onError: (err) => onError(err instanceof Error ? err.message : "Could not save"),
  });

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (locked || !canSave) return;
        save.mutate();
      }}
    >
      <div>
        <Label htmlFor="sc-name">Score card</Label>
        <Input id="sc-name" value={name} disabled={locked} onChange={(e) => setName(e.target.value)} />
      </div>
      <div>
        <Label htmlFor="sc-blurb">What it scores</Label>
        <Input
          id="sc-blurb"
          value={description}
          disabled={locked}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
        Criteria · weights {total}
      </p>
      <ul className="space-y-2">
        {lines.map((line, i) => (
          <li key={line.id || i} className="grid grid-cols-[1fr_4.5rem_2rem] items-center gap-1">
            <Input
              value={line.name}
              disabled={locked}
              onChange={(e) =>
                setLines((prev) => prev.map((p, j) => (j === i ? { ...p, name: e.target.value } : p)))
              }
              className="h-8 text-xs"
            />
            <Input
              inputMode="numeric"
              value={String(line.weight)}
              disabled={locked}
              onChange={(e) =>
                setLines((prev) =>
                  prev.map((p, j) => (j === i ? { ...p, weight: Number(e.target.value) || 0 } : p)),
                )
              }
              className="h-8 text-xs"
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 px-1"
              disabled={locked}
              onClick={() => setLines((prev) => prev.filter((_, j) => j !== i))}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </li>
        ))}
      </ul>
      {!locked ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() =>
              setLines((prev) => [
                ...prev,
                { id: 0, name: "New line", weight: 10, sortOrder: prev.length, notes: "" },
              ])
            }
          >
            Add criterion
          </Button>
          <Button type="submit" size="sm" variant={canSave ? "primary" : "secondary"} disabled={!canSave || save.isPending}>
            {save.isPending ? "Saving…" : "Save card"}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted">Locked. An admin or estimator unlocks it to edit.</p>
      )}
    </form>
  );
}
