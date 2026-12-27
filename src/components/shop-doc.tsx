import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PrintButton } from "@/components/print-button";
import { readStored } from "@/lib/legacy-keys";

const STORE = "crok.apps.doc.v1";

function run(cmd: string, value?: string) {
  document.execCommand(cmd, false, value);
}

export function ShopDoc() {
  const bodyRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("Untitled");
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    try {
      const raw = readStored(localStorage, STORE);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { title?: string; html?: string };
      if (parsed.title) setTitle(parsed.title);
      if (parsed.html && bodyRef.current) bodyRef.current.innerHTML = parsed.html;
    } catch {
      /* ignore */
    }
  }, []);

  function persist() {
    try {
      localStorage.setItem(STORE, JSON.stringify({ title, html: bodyRef.current?.innerHTML ?? "" }));
    } catch {
      /* ignore */
    }
  }

  function download(kind: "doc" | "html") {
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1>${bodyRef.current?.innerHTML ?? ""}</body></html>`;
    const blob = new Blob([html], { type: kind === "doc" ? "application/msword" : "text/html" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${title || "document"}.${kind}`;
    a.click();
    URL.revokeObjectURL(a.href);
    setNote(`Saved .${kind}.`);
  }

  async function openFile(file: File) {
    const text = await file.text();
    const doc = new DOMParser().parseFromString(text, "text/html");
    const heading = doc.querySelector("h1")?.textContent?.trim();
    if (heading) setTitle(heading);
    else setTitle(file.name.replace(/\.(html|htm|doc|txt)$/i, "") || "Untitled");
    if (bodyRef.current) {
      const clone = doc.body.cloneNode(true) as HTMLElement;
      clone.querySelector("h1")?.remove();
      bodyRef.current.innerHTML = clone.innerHTML || `<p>${escapeHtml(text)}</p>`;
    }
    setNote(`Opened ${file.name}.`);
    persist();
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Input className="h-8 w-64 px-2 text-sm" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={persist} aria-label="Document title" data-help="doc-title" />
        <Button type="button" size="sm" variant="secondary" onClick={() => run("bold")}>Bold</Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => run("italic")}>Italic</Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => run("underline")}>Underline</Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => run("formatBlock", "H2")}>Heading</Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => run("insertUnorderedList")}>List</Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => run("insertOrderedList")}>Numbers</Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => run("justifyLeft")}>Left</Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => run("justifyCenter")}>Center</Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => insertTable(bodyRef.current)}>Table</Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => fileRef.current?.click()}>Open</Button>
        <Button type="button" size="sm" variant="secondary" data-help="doc-save" onClick={() => download("doc")}>Save Word</Button>
        <PrintButton />
        <Button type="button" size="sm" variant="ghost" onClick={() => { setTitle("Untitled"); if (bodyRef.current) bodyRef.current.innerHTML = "<p></p>"; setNote("Cleared."); persist(); }}>New</Button>
        <input ref={fileRef} type="file" accept=".html,.htm,.txt,.doc" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; if (file) void openFile(file); e.target.value = ""; }} />
      </div>
      {note ? <p className="mb-2 text-xs text-muted">{note}</p> : null}
      <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-[#f7f4ee] p-4" data-help="doc-page">
        <div className="mx-auto min-h-[32rem] max-w-[44rem] bg-white px-10 py-10 text-[#1c1b16] shadow-sm">
          <p className="mb-6 font-display text-2xl font-semibold tracking-tight">{title || "Untitled"}</p>
          <div ref={bodyRef} className="min-h-[24rem] text-[15px] leading-7 outline-none [&_h2]:mt-5 [&_h2]:text-xl [&_h2]:font-semibold [&_table]:my-3 [&_table]:w-full [&_td]:border [&_td]:border-[#d6d1c7] [&_td]:px-2 [&_td]:py-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5" contentEditable suppressContentEditableWarning onInput={persist} onBlur={persist}>
            <p></p>
          </div>
        </div>
      </div>
      <p className="mt-2 text-xs text-muted">Open source page editor. No macros. Draft stays on this browser. Save Word when you need a file; store the finished copy in Storage if it belongs on a job.</p>
    </div>
  );
}

function insertTable(root: HTMLDivElement | null) {
  if (!root) return;
  root.focus();
  document.execCommand("insertHTML", false, "<table><tr><td>Item</td><td>Qty</td><td>Notes</td></tr><tr><td></td><td></td><td></td></tr><tr><td></td><td></td><td></td></tr></table><p></p>");
}

function escapeHtml(value: string) {
  const amp = "&" + "amp;";
  const lt = "&" + "lt;";
  const gt = "&" + "gt;";
  const quot = "&" + "quot;";
  return value.replace(/&/g, amp).replace(/</g, lt).replace(/>/g, gt).replace(/"/g, quot);
}
