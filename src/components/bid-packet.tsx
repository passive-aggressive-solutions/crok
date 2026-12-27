import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { LabGpuNotice } from "@/components/lab-gpu-notice";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { canSeeBidScanText } from "@/lib/access";
import { formatDeviceDateTime } from "@/lib/clock-time";
import { fileToBase64 } from "@/lib/file-b64";
import { addBidPacket, finishBidUpload, getIngestStatus, listDocuments, putBidChunk, readBidPages, startBidUpload } from "@/lib/ingest";
import { cn } from "@/lib/cn";
import { useMyAccess } from "@/lib/use-access";

function bidWhen(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return formatDeviceDateTime(d);
}

function gpuWait(busyWith: string) {
  return busyWith ? `waiting for GPU (busy with ${busyWith})` : "waiting for GPU";
}

function bidState(status: string, busyWith: string) {
  if (status === "queued") return gpuWait(busyWith);
  if (status === "ocr") return "4090 reading";
  if (status === "extracted") return "scored";
  if (status === "rejected") return "stopped";
  return status;
}

function bidProgress(status: string, ocrText: string, busyWith: string): { pct: number; label: string } | null {
  if (status === "queued") return { pct: 0, label: gpuWait(busyWith) };
  if (status === "ocr") {
    const m = /^progress:(\d+):(.*)$/.exec(ocrText || "");
    if (m) return { pct: Math.max(12, Math.min(99, Number(m[1]) || 30)), label: m[2] || "4090 reading" };
    return { pct: 35, label: "4090 has the packet" };
  }
  if (status === "extracted") return { pct: 100, label: "Scored" };
  return null;
}

const CHUNK_BYTES = 1_200_000;

function failText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object" && "message" in err) {
    const message = String((err as { message: unknown }).message || "");
    if (message) return message;
  }
  return "Upload failed";
}

function bidStem(filename: string) {
  return filename.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim().slice(0, 120) || filename;
}

async function queueOne(opts: {
  file: File;
  name: string;
  industryId: number;
  scoreCardId: number;
}) {
  const { file } = opts;
  if (file.size > 24 * 1024 * 1024) throw new Error(`${file.name} is over 24 MB`);
  if (file.size === 0) throw new Error(`${file.name} is empty`);
  if (file.size <= CHUNK_BYTES) {
    const base64 = await fileToBase64(file);
    return addBidPacket({
      data: {
        name: opts.name,
        filename: file.name,
        contentType: file.type || "application/pdf",
        base64,
        industryId: opts.industryId,
        scoreCardId: opts.scoreCardId,
      },
    });
  }
  const totalChunks = Math.ceil(file.size / CHUNK_BYTES);
  const started = await startBidUpload({
    data: {
      name: opts.name,
      filename: file.name,
      contentType: file.type || "application/pdf",
      industryId: opts.industryId,
      scoreCardId: opts.scoreCardId,
      totalChunks,
    },
  });
  for (let seq = 0; seq < totalChunks; seq += 1) {
    const blob = file.slice(seq * CHUNK_BYTES, Math.min(file.size, (seq + 1) * CHUNK_BYTES));
    const base64 = await fileToBase64(new File([blob], file.name));
    await putBidChunk({ data: { id: started.id, seq, base64 } });
  }
  return finishBidUpload({ data: { id: started.id } });
}

export function BidPacketPanel({
  onOpen,
  selectedId,
  industryId,
  cardId,
}: {
  onOpen?: (documentId: number) => void;
  selectedId?: number | null;
  /** Highlighted industry in the Industry panel. */
  industryId?: number | null;
  /** Highlighted card in the Cards panel. */
  cardId?: number | null;
}) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [progress, setProgress] = useState("");
  const docsQ = useQuery({
    queryKey: ["documents", "bid"],
    queryFn: () => listDocuments({ data: { kind: "bid" } }),
    refetchInterval: (query) => {
      const rows = query.state.data ?? [];
      return rows.some((d) => d.status === "queued" || d.status === "ocr") ? 3000 : 8000;
    },
  });
  const gpuQ = useQuery({
    queryKey: ["ingest-status"],
    queryFn: () => getIngestStatus(),
    refetchInterval: 8000,
  });
  const docs = (docsQ.data ?? []).filter((d) => d.status !== "rejected" || d.ocrText).slice(0, 24);
  const gpu = gpuQ.data?.devices.find((d) => d.id === "gpu");
  const busyWith = gpuQ.data?.gpuLease?.busy ? gpuQ.data.gpuLease.purpose : "";
  const needsName = files.length === 1 && !name.trim();
  const queueHint = !cardId
    ? "Select a score card in the Cards panel."
    : !files.length
      ? "Choose a packet."
      : needsName
        ? "Name the bid."
        : "";
  const canQueue = Boolean(cardId) && files.length > 0 && !needsName;
  const me = useMyAccess();
  const canScan = canSeeBidScanText(me);
  const [debug, setDebug] = useState(false);
  const pagesQ = useQuery({
    queryKey: ["bid-pages", selectedId],
    queryFn: () => readBidPages({ data: { id: selectedId || 0 } }),
    enabled: Boolean(debug && canScan && selectedId),
  });

  const up = useMutation({
    mutationFn: async () => {
      if (!files.length) throw new Error("Choose a packet.");
      if (files.length === 1 && !name.trim()) throw new Error("Name the bid.");
      if (!industryId || !cardId) throw new Error("Select a score card in the Cards panel.");
      const failed: string[] = [];
      let lastId = 0;
      let count = 0;
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        setProgress(`${i + 1} of ${files.length} · ${file.name}`);
        const bidName = files.length === 1 ? name.trim() : bidStem(file.name);
        try {
          const res = await queueOne({
            file,
            name: bidName,
            industryId: Number(industryId),
            scoreCardId: Number(cardId),
          });
          lastId = res.id;
          count += 1;
          void qc.invalidateQueries({ queryKey: ["documents"] });
        } catch (err) {
          failed.push(`${file.name}: ${failText(err)}`);
        }
      }
      setProgress("");
      if (!count) throw new Error(failed.join("\n") || "Upload failed");
      return { id: lastId, count, failed };
    },
    onSuccess: (res) => {
      if (fileRef.current) fileRef.current.value = "";
      setFiles([]);
      if (!res.failed.length) {
        setName("");
      }
      void qc.invalidateQueries({ queryKey: ["documents"] });
      onOpen?.(res.id);
    },
  });

  return (
    <section className="shrink-0 rounded-xl border border-border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-muted">
            GPU · potential bid
          </p>
          <h2 className="font-display text-lg font-semibold">Bid ingest</h2>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            Drop one packet or several. Each file is queued on its own. The score decides estimate or pass.
          </p>
          <div className="mt-2 max-w-3xl">
            <LabGpuNotice />
          </div>
        </div>
        <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">
          {gpu?.live ? `GPU live ${gpu.ageSec ?? 0}s` : "GPU waiting"}
        </span>
      </div>
      <form
        data-help="score-ingest"
        className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          up.mutate();
        }}
      >
        <div>
          <Label htmlFor="bid-name">Bid</Label>
          <Input id="bid-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Job name" className="h-8 text-xs" />
        </div>
        <div>
          <Label htmlFor="bid-file">Packet</Label>
          <input
            id="bid-file"
            ref={fileRef}
            type="file"
            multiple
            accept="application/pdf,.pdf,.zip,.dwg"
            onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
            className="block w-full text-xs text-muted file:mr-2 file:rounded-sm file:border file:border-border file:bg-raised file:px-2 file:py-1 file:text-xs file:text-fg"
          />
          {files.length > 1 ? (
            <p className="mt-1 truncate text-[11px] text-muted">{files.length} files selected</p>
          ) : null}
        </div>
        <div>
          <Button type="submit" size="sm" disabled={up.isPending || !canQueue}>
            {up.isPending
              ? progress || "Queuing…"
              : files.length > 1
                ? `Queue ${files.length} for GPU`
                : "Queue for GPU"}
          </Button>
          {!up.isPending && queueHint ? <p className="mt-1 text-[11px] text-muted">{queueHint}</p> : null}
        </div>
      </form>
      {up.isError ? (
        <p className="mt-2 whitespace-pre-wrap text-sm text-danger">
          {failText(up.error)}
        </p>
      ) : null}
      {up.isSuccess && up.data.failed.length ? (
        <p className="mt-2 whitespace-pre-wrap text-sm text-danger">
          {`Queued ${up.data.count}. Still need:\n${up.data.failed.join("\n")}`}
        </p>
      ) : null}
      {canScan ? (
        <label className="mt-3 flex items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={debug}
            onChange={(e) => setDebug(e.target.checked)}
          />
          Show scanned text
        </label>
      ) : null}
      {docs.length ? (
        <div className="mt-3 border-t border-border" data-help="score-result">
          <div className="hidden gap-3 py-2 text-[10px] font-medium uppercase tracking-[0.14em] text-muted lg:grid lg:grid-cols-[minmax(0,1fr)_3.5rem_9rem_minmax(0,1.3fr)]">
            <span>Bid</span>
            <span>Score</span>
            <span>Date · Time</span>
            <span>Criteria</span>
          </div>
          <ul className="divide-y divide-border">
            {docs.map((d) => {
              const prog = bidProgress(d.status, d.ocrText, busyWith);
              const scored = d.status === "extracted" && d.facts.overall != null;
              const criteria = (d.scoreLines ?? [])
                .map((line) => `${line.name} ${Number(line.score).toFixed(0)}`)
                .join(", ");
              return (
                <li key={d.id} className="py-2">
                  <button
                    type="button"
                    onClick={() => onOpen?.(d.id)}
                    className={cn(
                      "grid w-full gap-1 text-left text-sm lg:grid-cols-[minmax(0,1fr)_3.5rem_9rem_minmax(0,1.3fr)] lg:items-start lg:gap-3",
                      d.id === selectedId ? "text-fg" : "text-muted hover:text-fg",
                    )}
                  >
                    <span className="min-w-0">
                      <span className="block truncate">{d.facts.bidName || d.filename}</span>
                      <span className="block truncate text-xs text-muted">
                        {d.facts.client || d.filename} · {prog?.label || bidState(d.status, busyWith)}
                        {d.status === "rejected" && d.ocrText ? ` · ${d.ocrText}` : ""}
                      </span>
                    </span>
                    <span className="font-mono text-xs tabular-nums">
                      {scored ? Number(d.facts.overall).toFixed(1) : "—"}
                    </span>
                    <span className="text-xs text-muted">{bidWhen(d.updatedAt || d.createdAt)}</span>
                    <span className="text-xs text-muted">{criteria || (scored ? "No criteria stored" : "")}</span>
                  </button>
                  {prog && d.status === "ocr" ? (
                    <div className="mt-1 lg:max-w-[16rem]">
                      <div className="h-1.5 overflow-hidden rounded-full bg-raised">
                        <div
                          className={cn("h-full bg-ok transition-all", d.status === "ocr" && "animate-pulse")}
                          style={{ width: `${prog.pct}%` }}
                        />
                      </div>
                    </div>
                  ) : null}
                  {debug && canScan && d.id === selectedId ? (
                    <div className="mt-2 max-h-80 space-y-3 overflow-auto rounded-lg border border-border bg-raised p-3">
                      {(pagesQ.data?.pages ?? []).length ? (
                        pagesQ.data?.pages.map((page, i) => (
                          <section key={`${d.id}-${i}`}>
                            <p className="text-[10px] font-medium uppercase tracking-[0.14em] text-muted">
                              Page {i + 1}
                            </p>
                            <pre className="mt-1 whitespace-pre-wrap font-code text-[11px] leading-relaxed text-fg">
                              {page}
                            </pre>
                          </section>
                        ))
                      ) : (
                        <p className="text-sm text-muted">
                          {pagesQ.isFetching
                            ? "Reading the stored file…"
                            : pagesQ.isError
                              ? failText(pagesQ.error)
                              : pagesQ.data?.note || "No text stored for this scan."}
                        </p>
                      )}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
