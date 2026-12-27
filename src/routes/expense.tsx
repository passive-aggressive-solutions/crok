import { createFileRoute, Link } from "@tanstack/react-router";
import { ApprovalChip } from "@/components/approval-chip";
import { ReceiptCoding } from "@/components/receipt-coding";
import { myReceiptStatuses, resubmitMyReceipt, takeBackMyReceipt } from "@/lib/approvals";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { RevealMoney, RevealText } from "@/components/reveal";
import { useAssistantPage } from "@/components/assistant-panel";
import { Button } from "@/components/ui/button";
import { Label, Select } from "@/components/ui/input";
import { getUploadLimits, putFileChunk, startFileUpload } from "@/lib/file-chunks";
import { eachUploadChunk, fileToBase64, prepareShelfUpload, uploadChunkCount } from "@/lib/file-b64";
import { addExpenseReceipt, CHARGE_CATEGORIES, extractDocument, finishExpenseUpload, listDocuments, listExpenses, postDocument, rejectDocument } from "@/lib/ingest";
import { canEditModule } from "@/lib/module-grant-core";
import { useMyAccess } from "@/lib/use-access";
import { FILE_MAX_BYTES } from "@/lib/upload-limit";
import { expenseFieldSuggestions, receiptTotalBlocked, vendorNeedsPick, vendorProblem } from "@/lib/receipt-rules";
import { listChargeJobs } from "@/lib/charge-jobs";
import { PHONE_TAPS } from "@/lib/tap";
import { LabGpuNotice } from "@/components/lab-gpu-notice";
import { ReceiptReadyBanner, ReceiptWaitCard } from "@/components/receipt-wait";
import { useNow } from "@/components/use-now";
import { waitPhase } from "@/lib/receipt-wait";

/** Form note while a receipt waits; cleared once nothing is waiting. */
const IN_LINE_NOTE = "In line. We'll read it below; you can keep working.";

export const Route = createFileRoute("/expense")({ component: ExpensePage });

function ExpensePage() {
  useAssistantPage({});
  const canEdit = canEditModule(useMyAccess(), "expense");
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [jobRef, setJobRef] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const docsQ = useQuery({
    queryKey: ["documents", "expense"],
    queryFn: () => listDocuments({ data: { kind: "expense" } }),
    refetchInterval: (q) => {
      const rows = q.state.data ?? [];
      return rows.some((d) => d.status === "queued" || d.status === "ocr") ? 4000 : false;
    },
  });
  const expQ = useQuery({
    queryKey: ["expenses"],
    queryFn: () => listExpenses(),
  });
  const statusQ = useQuery({
    queryKey: ["my-receipt-statuses"],
    queryFn: () => myReceiptStatuses(),
  });
  const approvalOf = new Map((statusQ.data?.items ?? []).filter((i) => i.kind === "x").map((i) => [i.id, i]));
  const afterFix = () => {
    void qc.invalidateQueries({ queryKey: ["my-receipt-statuses"] });
    void qc.invalidateQueries({ queryKey: ["expenses"] });
    void qc.invalidateQueries({ queryKey: ["documents", "expense"] });
  };
  const resubmit = useMutation({
    mutationFn: (id: number) => resubmitMyReceipt({ data: { kind: "x", id } }),
    onSuccess: () => { setNote("Resubmitted for approval."); afterFix(); },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not resubmit"),
  });
  const takeBack = useMutation({
    mutationFn: (id: number) => takeBackMyReceipt({ data: { kind: "x", id } }),
    onSuccess: () => { setNote("Back in your inbox above. Fix it and accept it again."); afterFix(); },
    onError: (err) => setNote(err instanceof Error ? err.message : "Could not take it back"),
  });
  const jobsQ = useQuery({
    queryKey: ["charge-jobs"],
    queryFn: () => listChargeJobs(),
  });
  const [category, setCategory] = useState<Record<number, string>>({});
  const [coding, setCoding] = useState<Record<number, { costCodeId: number | null; materialId: number | null }>>({});
  const [vendor, setVendor] = useState<Record<number, string>>({});
  const [amount, setAmount] = useState<Record<number, string>>({});
  const [spentOn, setSpentOn] = useState<Record<number, string>>({});
  const [personal, setPersonal] = useState<Record<number, boolean>>({});
  const [sending, setSending] = useState<{ name: string; at: number } | null>(null);
  /** Receipts seen waiting this visit; they get the checkmark animation when they finish. */
  const watched = useRef(new Set<number>());
  const upload = useMutation({
    mutationFn: async () => {
      const file = fileRef.current?.files?.[0];
      if (!file) throw new Error("Select a receipt");
      if (!jobRef) throw new Error("Pick the job this expense is to");
      let limits = { requestMax: FILE_MAX_BYTES, fileMax: FILE_MAX_BYTES };
      try {
        const got = await getUploadLimits();
        if (got.requestMax > 0 && got.fileMax > 0) limits = { requestMax: got.requestMax, fileMax: got.fileMax };
      } catch {
        /* Stay on the 8 MB cap if the limit check cannot be reached. */
      }
      const ready = await prepareShelfUpload(file, limits);
      if (ready.mode === "chunk") {
        const started = await startFileUpload({
          data: {
            kind: "expense",
            ref: jobRef,
            filename: ready.file.name,
            contentType: ready.file.type || "application/pdf",
            totalChunks: uploadChunkCount(ready.file.size),
          },
        });
        await eachUploadChunk(ready.file, async ({ seq, base64 }) => {
          await putFileChunk({ data: { id: started.id, seq, base64 } });
        });
        return finishExpenseUpload({ data: { id: started.id } });
      }
      const base64 = await fileToBase64(ready.file);
      const res = await addExpenseReceipt({
        data: {
          ref: jobRef,
          filename: ready.file.name,
          contentType: ready.file.type || "application/octet-stream",
          base64,
        },
      });
      if (res.extracted === false && !res.id) {
        throw new Error(res.error || "That receipt was not read");
      }
      return res;
    },
    onSuccess: (res) => {
      if (fileRef.current) fileRef.current.value = "";
      if (res.extracted === false && res.queued) {
        setNote(IN_LINE_NOTE);
      } else if (res.extracted === false && res.error) {
        setNote(res.error);
      }
    },
    onSettled: () => {
      setSending(null);
      void qc.invalidateQueries({ queryKey: ["documents"] });
    },
  });
  const extract = useMutation({
    mutationFn: (id: number) => extractDocument({ data: { id } }),
    onSuccess: (res) => {
      if ("queued" in res && res.queued) {
        setNote(IN_LINE_NOTE);
      }
      void qc.invalidateQueries({ queryKey: ["documents"] });
    },
  });
  const post = useMutation({
    mutationFn: (input: { id: number; category: string; vendor: string; amount: number; spentOn?: string; costCodeId?: number; materialId?: number; personal?: boolean }) =>
      postDocument({ data: input }),
    onError: (e) => setNote(e instanceof Error ? e.message : "Could not accept that receipt"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["documents"] });
      void qc.invalidateQueries({ queryKey: ["expenses"] });
    },
  });
  const reject = useMutation({
    mutationFn: (id: number) => rejectDocument({ data: { id } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["documents"] }),
  });
  const docs = (docsQ.data ?? []).filter((d) => d.status !== "posted" && d.status !== "rejected");
  const waiting = docs.some((d) => d.status === "queued" || d.status === "ocr");
  useEffect(() => {
    for (const d of docsQ.data ?? []) {
      if (d.status === "queued" || d.status === "ocr") watched.current.add(d.id);
    }
  }, [docsQ.data]);
  const now = useNow(waiting || upload.isPending || extract.isPending);
  useEffect(() => {
    if (!waiting) setNote((current) => (current === IN_LINE_NOTE ? null : current));
  }, [waiting]);
  const posted = expQ.data ?? [];
  const jobs = jobsQ.data ?? [];
  const total = posted.reduce((s, r) => s + r.amount, 0);

  return (
    <AppShell>
      <div className={`${PHONE_TAPS} min-w-0 max-w-full overflow-x-clip`}>
      <p className="max-w-xl text-sm text-muted">
        Add a receipt to a job. It does not become a bid line.
      </p>
      <div className="mt-3 max-w-3xl">
        <LabGpuNotice />
      </div>
      <p className="mt-3 text-sm text-muted">
        Posted <RevealMoney screen={300} amount={total} className="font-mono text-fg tabular-nums" />
        {canEdit ? null : <span className="ml-2 text-xs">View only</span>}
      </p>

      {canEdit ? <form
        id="expense-queue"
        className="mt-6 grid w-full min-w-0 max-w-full gap-3 rounded-xl border border-border bg-surface p-3 sm:flex sm:flex-wrap sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          setNote(null);
          const picked = fileRef.current?.files?.[0];
          setSending(picked && jobRef ? { name: picked.name, at: Date.now() } : null);
          upload.mutate();
        }}
      >
        <div className="w-full min-w-0 sm:min-w-[12rem] sm:flex-1" data-help="exp-job">
          <Label htmlFor="exp-job">Job this expense is to</Label>
          <Select id="exp-job" value={jobRef} onChange={(e) => setJobRef(e.target.value)}>
            <option value="">Select job</option>
            {jobs.map((j) => (
              <option key={`${j.source}-${j.number}`} value={j.number}>
                {j.number} · {j.name || "Untitled"}
              </option>
            ))}
          </Select>
        </div>
        <div className="w-full min-w-0 sm:min-w-[10rem] sm:flex-1" data-help="exp-file">
          <Label htmlFor="exp-file">Receipt</Label>
          <input
            id="exp-file"
            ref={fileRef}
            type="file"
            accept="image/*,application/pdf"
            className="block w-full min-w-0 max-w-full text-xs text-muted file:mr-2 file:rounded-sm file:border file:border-border file:bg-raised file:px-2 file:py-1 file:text-xs file:text-fg"
          />
        </div>
        <Button type="submit" size="sm" className="w-full sm:w-auto" data-help="exp-add" disabled={upload.isPending}>
          {upload.isPending ? "Uploading…" : "Add"}
        </Button>
        {upload.isError ? (
          <p className="w-full text-sm text-danger">
            {upload.error instanceof Error ? upload.error.message : "Upload failed"}
          </p>
        ) : null}
        {note ? <p className="w-full text-sm text-muted">{note}</p> : null}
      </form> : null}

      <div className="mt-6 grid min-w-0 max-w-full gap-6 lg:grid-cols-2 [&>*]:min-w-0 [&>*]:max-w-full">
        <section className="min-w-0 max-w-full" data-help="exp-queue">
          <h2 className="font-display text-sm font-semibold uppercase tracking-wider">Receipts</h2>
          <ul className="mt-3 min-w-0 max-w-full divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
            {upload.isPending && sending ? (
              <li className="px-4 py-3">
                <ReceiptWaitCard id={0} filename={sending.name} phase="uploading" startedAt={sending.at} now={now} />
              </li>
            ) : null}
            {docs.length === 0 ? (
              upload.isPending && sending ? null : (
                <li className="px-4 py-8 text-sm text-muted">
                  <p className="text-fg">No receipts in line right now.</p>
                  <p className="mt-1">Pick a job, add a photo or PDF above, and we&apos;ll read the vendor and total for you.</p>
                </li>
              )
            ) : (
              docs.map((d) => {
                const held = receiptTotalBlocked(d.facts);
                const sug = expenseFieldSuggestions(d.ocrText, d.facts);
                const seen = held ? 0 : sug.amount;
                const charge = category[d.id] || d.facts.costCode || "";
                // A bad machine vendor stays blank. A "Receipt from …" line becomes the shop name.
                const review = d.status === "extracted" && d.scope === "job" && vendorNeedsPick(d.facts, d.ocrText);
                const vendorBad = vendorNeedsPick({ vendor: d.facts.vendor }, d.ocrText);
                const suggestedName = sug.vendor && !vendorProblem(sug.vendor, d.ocrText) ? sug.vendor : "";
                const vendorText = vendor[d.id] ?? (vendorBad && !suggestedName ? "" : suggestedName);
                const vendorMissing = review && !vendorText.trim();
                const amountText = amount[d.id] ?? (seen > 0 ? seen.toFixed(2) : "");
                const dateEdited = spentOn[d.id] !== undefined;
                const dateText = dateEdited ? spentOn[d.id] : sug.spentOn;
                const suggest = !held && sug.suggested;
                const accepted = Number(amountText);
                const scan = d.ocrText.trim();
                const readingNow = extract.isPending && extract.variables === d.id;
                const readFailed = !readingNow && extract.isError && extract.variables === d.id;
                const phase = readingNow
                  ? "reading"
                  : waitPhase({
                      status: d.status,
                      readErrors: d.readErrors,
                      summary: d.facts.summary,
                      readFailed: readFailed && d.status !== "extracted",
                    });
                const jobLine = d.jobNumber ? `${d.jobNumber}${d.jobName ? ` · ${d.jobName}` : ""}` : "";
                const fresh = watched.current.has(d.id);
                if (d.status !== "extracted" || readingNow) {
                  const failNote = extract.error instanceof Error ? extract.error.message : "We couldn't read that receipt.";
                  return (
                    <li key={d.id} className="min-w-0 max-w-full overflow-hidden px-3 py-3 sm:px-4">
                      <ReceiptWaitCard
                        id={d.id}
                        filename={d.filename}
                        jobLine={jobLine}
                        phase={phase}
                        startedAt={d.createdAt}
                        now={now}
                        queueAhead={d.queueAhead}
                        error={phase === "failed" ? `${failNote} Try again, or skip it and add a clearer photo.` : undefined}
                        actions={
                          canEdit ? (
                          <>
                            {phase === "queued" || phase === "retrying" || phase === "failed" ? (
                              <Button
                                type="button"
                                size="sm"
                                variant={phase === "failed" ? "primary" : "secondary"}
                                disabled={extract.isPending}
                                onClick={() => extract.mutate(d.id)}
                              >
                                {phase === "failed" ? "Try again" : "Read now"}
                              </Button>
                            ) : null}
                            <Button type="button" size="sm" variant="ghost" onClick={() => reject.mutate(d.id)}>
                              Skip
                            </Button>
                          </>
                          ) : null
                        }
                      />
                    </li>
                  );
                }
                const gaveUp = phase === "failed";
                const readMs = fresh ? Date.parse(d.updatedAt) - Date.parse(d.createdAt) : undefined;
                return (
                <li key={d.id} className="min-w-0 max-w-full overflow-hidden px-3 py-3 sm:px-4">
                  <ReceiptReadyBanner
                    vendor={vendorText}
                    total={accepted > 0 ? accepted : seen}
                    readMs={readMs}
                    fresh={fresh}
                    failed={gaveUp}
                    failedNote={gaveUp ? d.facts.summary : undefined}
                    suggested={suggest}
                    hint={suggest ? sug.hint : undefined}
                    note={
                      held && d.facts.reviewReason
                        ? `${d.facts.reviewReason[0].toUpperCase()}${d.facts.reviewReason.slice(1)}`
                        : undefined
                    }
                    onRetry={canEdit ? () => extract.mutate(d.id) : undefined}
                    retrying={readingNow}
                  />
                  <div className="min-w-0 max-w-full">
                    <div className="min-w-0">
                      <p className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-sm font-medium">
                        <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere]">{d.filename}</span>
                        {held || (review && vendorBad) ? (
                          <span className="shrink-0 rounded-full border border-warn/50 bg-warn/30 px-2 py-0.5 text-[11px] font-medium text-fg">
                            Needs review
                          </span>
                        ) : suggest ? (
                          <span className="shrink-0 rounded-full border border-warn/50 bg-warn/30 px-2 py-0.5 text-[11px] font-medium text-fg">
                            Suggested
                          </span>
                        ) : review ? (
                          <span className="shrink-0 rounded-full border border-warn/50 bg-warn/30 px-2 py-0.5 text-[11px] font-medium text-fg">
                            Needs review
                          </span>
                        ) : null}
                      </p>
                      <dl className="mt-2 grid min-w-0 max-w-full grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1 text-sm sm:grid-cols-[5.5rem_minmax(0,1fr)]">
                        <dt className="text-xs text-muted">Job</dt>
                        <dd className="min-w-0 max-w-full break-words [overflow-wrap:anywhere]">
                          {d.jobNumber ? `${d.jobNumber}${d.jobName ? ` · ${d.jobName}` : ""}` : "No job"}
                        </dd>
                        <dt className="text-xs text-muted">Vendor</dt>
                        <dd className="min-w-0 max-w-full">
                          <input
                            value={vendorText}
                            readOnly={!canEdit}
                            onChange={(e) => setVendor((cur) => ({ ...cur, [d.id]: e.target.value }))}
                            aria-label="Vendor"
                            aria-invalid={vendorMissing || undefined}
                            placeholder={review ? "Type the vendor from the photo" : undefined}
                            className={`box-border w-full min-w-0 max-w-full rounded-md border bg-raised px-2 py-1 text-sm ${vendorMissing || (suggest && vendorText) ? "border-warn/50" : "border-border"}`}
                          />
                          {suggest && vendorText && !vendorBad ? (
                            <p className="mt-1 text-xs text-muted">Suggested from the receipt. Confirm the name.</p>
                          ) : null}
                          {review && vendorBad ? (
                            <p className="mt-1 break-words text-xs text-warn [overflow-wrap:anywhere]">
                              {d.facts.reviewReason ? `${d.facts.reviewReason[0].toUpperCase()}${d.facts.reviewReason.slice(1)}` : "Vendor unreadable"}.
                              {" "}Pick the vendor before accepting.
                              {d.facts.vendorRejected ? ` The reader saw "${d.facts.vendorRejected.slice(0, 60)}", which is not a shop name.` : ""}
                            </p>
                          ) : null}
                        </dd>
                        <dt className="text-xs text-muted">Total</dt>
                        <dd className="min-w-0 max-w-full">
                          <input
                            value={amountText}
                            inputMode="decimal"
                            readOnly={!canEdit}
                            onChange={(e) => setAmount((cur) => ({ ...cur, [d.id]: e.target.value }))}
                            aria-label="Total"
                            placeholder="0.00"
                            className={`box-border w-full min-w-0 max-w-full rounded-md border bg-raised px-2 py-1 font-mono text-sm ${suggest ? "border-warn/50" : "border-border"}`}
                          />
                          {suggest ? (
                            <p className="mt-1 text-xs text-muted">Suggested. Confirm this total, then accept.</p>
                          ) : null}
                          {held && d.facts.reviewReason ? (
                            <p className="mt-1 break-words text-xs text-warn [overflow-wrap:anywhere]">
                              {`${d.facts.reviewReason[0].toUpperCase()}${d.facts.reviewReason.slice(1)}`}. Type the total from the photo.
                            </p>
                          ) : null}
                        </dd>
                        {dateText || dateEdited ? (
                          <>
                            <dt className="text-xs text-muted">Date</dt>
                            <dd className="min-w-0 max-w-full">
                              <input
                                type="date"
                                value={dateText}
                                onChange={(e) => setSpentOn((cur) => ({ ...cur, [d.id]: e.target.value }))}
                                aria-label="Date"
                                className={`box-border w-full min-w-0 max-w-full rounded-md border bg-raised px-2 py-1 text-sm ${suggest ? "border-warn/50" : "border-border"}`}
                              />
                              {suggest ? <p className="mt-1 text-xs text-muted">Suggested from the receipt.</p> : null}
                            </dd>
                          </>
                        ) : null}
                        {sug.payLabel ? (
                          <>
                            <dt className="text-xs text-muted">On receipt</dt>
                            <dd className="min-w-0 break-words text-sm [overflow-wrap:anywhere]">
                              {sug.payLabel}
                              {suggest ? <span className="text-muted"> · suggested</span> : null}
                            </dd>
                          </>
                        ) : null}
                        <dt className="text-xs text-muted">Category</dt>
                        <dd className="min-w-0 max-w-full">
                          <Select
                            value={charge}
                            disabled={!canEdit}
                            onChange={(e) => setCategory((cur) => ({ ...cur, [d.id]: e.target.value }))}
                            aria-label="Charge category"
                          >
                            <option value="">Select</option>
                            {CHARGE_CATEGORIES.map((name) => (
                              <option key={name} value={name}>
                                {name}
                              </option>
                            ))}
                          </Select>
                        </dd>
                        <ReceiptCoding
                          projectId={d.projectId}
                          costCodeId={coding[d.id]?.costCodeId ?? null}
                          materialId={coding[d.id]?.materialId ?? null}
                          onChange={(v) => setCoding((cur) => ({ ...cur, [d.id]: v }))}
                        />
                        <dt className="text-xs text-muted">Paid with</dt>
                        <dd className="min-w-0">
                          <label className="flex min-h-11 min-w-0 items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              className="size-5 shrink-0"
                              disabled={!canEdit}
                              checked={Boolean(personal[d.id])}
                              onChange={(e) => setPersonal((cur) => ({ ...cur, [d.id]: e.target.checked }))}
                            />
                            <span className="min-w-0">Personal card — reimburse me</span>
                          </label>
                        </dd>
                      </dl>
                    </div>
                    {canEdit ? <div className="mt-3 flex w-full min-w-0 gap-2">
                      <Button
                        type="button"
                        size="sm"
                        className="min-h-11 flex-1"
                        disabled={!d.jobNumber || !(accepted > 0) || !charge || vendorMissing || post.isPending}
                        title={vendorMissing ? "Pick the vendor first" : undefined}
                        onClick={() =>
                          post.mutate({
                            id: d.id,
                            category: charge,
                            vendor: vendorText,
                            amount: accepted,
                            spentOn: dateEdited ? dateText : undefined,
                            costCodeId: coding[d.id]?.costCodeId ?? undefined,
                            materialId: coding[d.id]?.materialId ?? undefined,
                            personal: Boolean(personal[d.id]),
                          })
                        }
                      >
                        Accept
                      </Button>
                      <Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={() => reject.mutate(d.id)}>
                        Skip
                      </Button>
                    </div> : null}
                  </div>
                  <pre className="mt-2 max-h-64 max-w-full overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-raised p-3 font-code text-[11px] leading-relaxed text-fg [overflow-wrap:anywhere]">
                    {scan || "Nothing was read off this file. Type the total from the photo, then accept."}
                  </pre>
                </li>
                );
              })
            )}
          </ul>
        </section>
        <section data-help="exp-posted">
          <h2 className="font-display text-sm font-semibold uppercase tracking-wider">On jobs</h2>
          <ul className="mt-3 divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
            {posted.length === 0 ? (
              <li className="px-4 py-8 text-sm text-muted">Nothing posted yet.</li>
            ) : (
              posted.map((r) => (
                <li key={r.id} className="grid min-w-0 items-start gap-3 px-4 py-3 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_auto]">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      <RevealText screen={300} object="VENDOR" value={r.vendor || r.notes} empty="Expense" />
                    </p>
                    <p className="min-w-0 break-words text-xs text-muted">
                      <Link to="/jobs/$ref" params={{ ref: r.jobNumber }} className="inline-flex min-h-11 items-center hover:underline">
                        {r.jobNumber} · {r.jobName}
                      </Link>
                      {r.personal ? " · Personal card" : ""}
                      {r.costCode ? ` · ${r.costCode}` : ""}
                      {r.spentOn ? ` · ${r.spentOn}` : ""}
                    </p>
                    {r.filename ? <p className="mt-1 truncate text-xs text-muted">{r.filename}</p> : null}
                    {approvalOf.get(r.id) ? (
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                        <ApprovalChip status={approvalOf.get(r.id)!.status} reason={approvalOf.get(r.id)!.reason} />
                        {approvalOf.get(r.id)!.status === "rejected" ? (
                          <>
                            <span className="min-w-0 break-words">{approvalOf.get(r.id)!.reason}</span>
                            {canEdit ? (
                              <>
                            <Button type="button" size="sm" variant="secondary" disabled={takeBack.isPending} onClick={() => takeBack.mutate(r.id)}>
                              Fix it
                            </Button>
                            <Button type="button" size="sm" variant="ghost" disabled={resubmit.isPending} onClick={() => resubmit.mutate(r.id)}>
                              Resubmit as is
                            </Button>
                              </>
                            ) : null}
                          </>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap font-code text-[11px] leading-relaxed text-fg">
                    {r.scan || "No scan stored."}
                  </pre>
                  <RevealMoney screen={300} amount={r.amount} className="font-mono text-sm tabular-nums" />
                </li>
              ))
            )}
          </ul>
        </section>
      </div>
      </div>
    </AppShell>
  );
}
