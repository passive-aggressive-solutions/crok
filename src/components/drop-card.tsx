import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { PasswordConfirm, PasswordInput } from "@/components/password-input";
import { Button } from "@/components/ui/button";
import { Label, Select, Textarea } from "@/components/ui/input";
import { passwordMismatch } from "@/lib/auth/password-match";
import { formatDropExpiry } from "@/lib/clock-time";
import { base64ToBytes, openDrop } from "@/lib/file-crypto";
import { finishKnoxDrop, listKnoxDrops, putKnoxDrop, readKnoxDropAt, removeKnoxDrop, scanKnoxPlain, type KnoxDrop } from "@/lib/knox-drop";
import { runKnoxDrop } from "@/lib/knox-drop-run";

const DAYS = [1, 3, 7, 14, 30] as const;
const SLICE = 1_200_000;

type Meter = { label: string; pct: number; failed?: boolean };

function failText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "Could not drop that file";
}

/** Painted after mount so a server clock cannot write a zone label into the page. */
function DropWhen({ iso }: { iso: string }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
  }, []);
  if (!ready) return <>—</>;
  const text = formatDropExpiry(new Date(iso));
  return <>{text || "—"}</>;
}

function mask(id: string) {
  return `Drop ${id.slice(-6)}`;
}

function originalName(name: string) {
  const base = name.split(/[\\/]/).pop()?.trim() || "";
  if (!base || base === "." || base === "..") return "download.bin";
  return base.slice(0, 180);
}

function mb(n: number) {
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function saveBlob(blob: Blob, filename: string) {
  const name = originalName(filename);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
  return name;
}

async function writeFile(blob: Blob, filename: string) {
  const name = originalName(filename);
  const picker = (window as Window & { showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
  if (!picker) return saveBlob(blob, name);
  const handle = await picker({ suggestedName: name });
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
  return name;
}

async function readSealed(id: string, onMeter: (meter: Meter) => void) {
  const parts: Uint8Array[] = [];
  let offset = 0;
  let piece = 0;
  for (;;) {
    piece += 1;
    onMeter({ label: `Reading piece ${piece} · ${mb(offset)}`, pct: Math.min(95, piece) });
    const slice = await readKnoxDropAt({ data: { id, offset, length: SLICE } });
    const bytes = base64ToBytes(slice.base64);
    if (!bytes.length) break;
    parts.push(bytes);
    offset += bytes.length;
    if (bytes.length < SLICE) break;
  }
  const out = new Uint8Array(offset);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function DropCard() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [about, setAbout] = useState("");
  const [days, setDays] = useState<number>(7);
  const [note, setNote] = useState<string | null>(null);
  const [noteBad, setNoteBad] = useState(false);
  const [meter, setMeter] = useState<Meter | null>(null);
  const [pane, setPane] = useState<"drop" | "list">("drop");
  const dropsQ = useQuery({ queryKey: ["knox-drops"], queryFn: () => listKnoxDrops() });
  const drops = dropsQ.data ?? [];
  const drop = useMutation({
    mutationFn: async () => {
      const file = fileRef.current?.files?.[0];
      if (!file) throw new Error("Pick a file");
      return runKnoxDrop({
        file,
        password,
        confirm,
        about,
        days,
        onMeter: setMeter,
        scanChunk: (data) => scanKnoxPlain({ data }),
        putChunk: (data) => putKnoxDrop({ data }),
        finish: (data) => finishKnoxDrop({ data }),
      });
    },
    onSuccess: (out) => {
      if (fileRef.current) fileRef.current.value = "";
      setPassword("");
      setConfirm("");
      setAttempted(false);
      setAbout("");
      setNoteBad(false);
      setNote(`${out.about} is on knox. ${out.size.toLocaleString()} B.`);
      setPane("list");
      void qc.invalidateQueries({ queryKey: ["knox-drops"] });
    },
    onError: (err) => {
      const text = failText(err);
      setMeter({ label: `Failed. ${text}`, pct: 100, failed: true });
      setNoteBad(true);
      setNote(text);
    },
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <p className="mt-2 max-w-2xl shrink-0 text-sm leading-6 text-muted">
        Securely send files to anyone / anywhere on the planet.{" "}
        <a className="underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center" href="/open-storage-how.html" target="_blank" rel="noopener">How it works?</a>
      </p>
      <div role="tablist" aria-label="Sandbox" className="mt-4 flex shrink-0 gap-1 border-b border-border">
        {(
          [
            ["drop", "Drop"],
            ["list", "On knox"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={pane === id}
            className={`px-3 py-2 text-sm ${pane === id ? "border-b-2 border-primary font-medium text-fg" : "text-muted"}`}
            onClick={() => setPane(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {note ? <p className={`mt-4 shrink-0 text-sm ${noteBad ? "text-danger" : "text-muted"}`}>{note}</p> : null}
      {meter ? (
        <div className="mt-4 max-w-xl shrink-0">
          <p className={`text-sm ${meter.failed ? "text-danger" : "text-muted"}`}>{meter.label}</p>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-raised">
            <div className={`h-full ${meter.failed ? "bg-danger" : "bg-fg"}`} style={{ width: `${meter.pct}%` }} />
          </div>
        </div>
      ) : null}
      {pane === "list" ? null : (
      <div className="min-h-0 flex-1 overflow-y-auto">
      <form
        className="mt-4 grid h-fit w-full max-w-3xl shrink-0 gap-3 rounded-xl border border-border bg-surface p-4 sm:grid-cols-[minmax(0,1.4fr)_minmax(10rem,12rem)_7.5rem]"
        onSubmit={(e) => {
          e.preventDefault();
          setAttempted(true);
          setNoteBad(false);
          setNote(null);
          if (passwordMismatch(password, confirm)) return;
          drop.mutate();
        }}
      >
        <div data-help="drop-file">
          <Label htmlFor="drop-file">File</Label>
          <input id="drop-file" ref={fileRef} type="file" required className="mt-1 block w-full text-sm text-fg file:mr-3 file:h-11 file:rounded-sm file:border-0 file:bg-raised file:px-3 file:text-sm" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const file = e.dataTransfer.files?.[0]; if (file && fileRef.current) { const list = new DataTransfer(); list.items.add(file); fileRef.current.files = list.files; } }} />
        </div>
        <div data-help="drop-pass">
          <PasswordConfirm
            id="drop-pass"
            password={password}
            confirm={confirm}
            onPassword={setPassword}
            onConfirm={setConfirm}
            autoComplete="new-password"
            minLength={8}
            maxLength={256}
            placeholder="8+ characters"
            required
            attempted={attempted}
            disabled={drop.isPending}
          />
        </div>
        <div data-help="drop-days">
          <Label htmlFor="drop-days">Keep for</Label>
          <Select id="drop-days" className="mt-1" value={String(days)} onChange={(e) => setDays(Number(e.target.value))}>
            {DAYS.map((n) => (
              <option key={n} value={n}>{n} day{n === 1 ? "" : "s"}</option>
            ))}
          </Select>
        </div>
        <div data-help="drop-desc" className="sm:col-span-3">
          <Label htmlFor="drop-about">Description</Label>
          <Textarea id="drop-about" className="mt-1 min-h-28" rows={4} value={about} onChange={(e) => setAbout(e.target.value)} placeholder="What this drop is" maxLength={80} required />
          <div className="mt-3">
            <Button type="submit" data-help="drop-submit" disabled={drop.isPending}>{drop.isPending ? "Dropping..." : "Drop"}</Button>
          </div>
        </div>
      </form>
      </div>
      )}
      {pane === "drop" ? null : (
      <>
      <h2 className="mt-4 shrink-0 font-display text-xl font-semibold tracking-tight">Drops</h2>
      <ul className="mt-3 min-h-0 flex-1 divide-y divide-border overflow-y-auto rounded-xl border border-border" data-help="drop-list">
        {dropsQ.isError ? (
          <li className="px-4 py-8 text-sm text-danger">{failText(dropsQ.error)}</li>
        ) : drops.length === 0 ? (
          <li className="px-4 py-8 text-sm text-muted">Nothing on knox. Expired drops are already gone.</li>
        ) : (
          drops.map((row) => (
            <DropRow key={row.id} drop={row} onGone={() => void qc.invalidateQueries({ queryKey: ["knox-drops"] })} onNote={(text, bad) => { setNoteBad(bad); setNote(text); }} onMeter={setMeter} />
          ))
        )}
      </ul>
      </>
      )}
    </div>
  );
}

function DropRow({ drop, onGone, onNote, onMeter }: { drop: KnoxDrop; onGone: () => void; onNote: (text: string, bad: boolean) => void; onMeter: (meter: Meter | null) => void }) {
  const [pass, setPass] = useState("");
  const shown = drop.label || mask(drop.id);
  const who = drop.byName || "Unknown";
  const download = useMutation({
    mutationFn: async () => {
      const sealed = await readSealed(drop.id, onMeter);
      onMeter({ label: "Decrypting", pct: 100 });
      const opened = await openDrop(sealed, pass);
      const name = await writeFile(opened.blob, opened.filename);
      onMeter({ label: `Wrote ${opened.blob.size.toLocaleString()} B`, pct: 100 });
      return { name, size: opened.blob.size };
    },
    onSuccess: (out) => onNote(`${out.name} sent to this browser. ${out.size.toLocaleString()} B. Check the download bar.`, false),
    onError: (err) => {
      onMeter(null);
      const text = failText(err);
      onNote(text.toLowerCase().includes("abort") ? "Save cancelled. Nothing was written." : text, !text.toLowerCase().includes("abort"));
    },
  });
  const remove = useMutation({
    mutationFn: () => removeKnoxDrop({ data: { id: drop.id } }),
    onSuccess: () => { onNote(`${shown} deleted.`, false); onGone(); },
    onError: (err) => onNote(failText(err), true),
  });
  return (
    <li className="grid items-center gap-3 px-4 py-3 lg:grid-cols-[1fr_7rem_9rem_9rem_7rem_5rem]">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{shown}</p>
        <p className="mt-0.5 truncate text-[11px] text-muted">{who} · {mask(drop.id)}</p>
      </div>
      <p className="font-mono text-xs tabular-nums text-muted">{drop.size.toLocaleString()} B</p>
      <p className="text-xs text-muted">Deletes <DropWhen iso={drop.expiresAt} /></p>
      <form className="contents" onSubmit={(e) => { e.preventDefault(); download.mutate(); }}>
        <PasswordInput id={`drop-open-${drop.id}`} label="Password" autoComplete="off" minLength={8} maxLength={256} value={pass} onChange={setPass} placeholder="Password" required />
        <Button type="submit" size="sm" disabled={download.isPending}>{download.isPending ? "Reading" : "Download"}</Button>
        {drop.mine ? (
          <Button type="button" size="sm" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate()}>Delete</Button>
        ) : <span />}
      </form>
    </li>
  );
}
