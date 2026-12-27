import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ToggleEvent } from "react";
import { Input, Select } from "@/components/ui/input";
import { copySectionName } from "@/lib/section-clone-core";
import { cloneEstimateSection, copySectionFromProposal, listSectionCopySources } from "@/lib/section-clone";
import type { Job } from "@/lib/types";

import { placeAnchoredPanel } from "@/lib/ui/pane-frame";

function placePopover(anchor: HTMLElement, pop: HTMLElement, width: number) {
  placeAnchoredPanel(anchor, pop, width);
}

function NamePrompt({
  name,
  pending,
  message,
  onName,
  onCopy,
  onCancel,
}: {
  name: string;
  pending: boolean;
  message: string;
  onName: (value: string) => void;
  onCopy: () => void;
  onCancel: () => void;
}) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onCopy();
      }}
    >
      <span className="block text-[10px] text-muted">Section name</span>
      <Input
        autoFocus
        className="mt-1 h-7 text-xs"
        aria-label="Section name"
        data-testid="section-clone-name"
        value={name}
        onChange={(event) => onName(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
      />
      {message ? <p className="mt-1 text-[10px] text-danger">{message}</p> : null}
      <span className="mt-2 inline-flex gap-2">
        <button type="submit" className="text-xs text-fg" data-testid="section-clone-confirm" disabled={pending || !name.trim()}>
          {pending ? "Copying…" : "Copy"}
        </button>
        <button type="button" className="text-xs text-muted" onClick={onCancel}>
          Cancel
        </button>
      </span>
    </form>
  );
}

/** Copies this section and asks for the new name. */
export function SectionCloneButton({
  job,
  sectionId,
  sectionName,
  onSaved,
  onError,
}: {
  job: Job;
  sectionId: number;
  sectionName: string;
  onSaved: (job: Job) => void;
  onError: (err: unknown) => void;
}) {
  const popId = useId().replace(/:/g, "");
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [name, setName] = useState(() => copySectionName(sectionName));
  const [message, setMessage] = useState("");
  const save = useMutation({
    mutationFn: () => cloneEstimateSection({ data: { ref: job.number, id: sectionId, name } }),
    onSuccess: (next) => {
      setMessage("");
      pop.current?.hidePopover();
      onSaved(next);
    },
    onError: (err) => {
      const text = err instanceof Error ? err.message : "Could not copy the section";
      setMessage(text);
      onError(err);
    },
  });
  useEffect(() => {
    function onScroll(event: Event) {
      const target = event.target instanceof Node ? event.target : null;
      const node = pop.current;
      if (!node?.matches(":popover-open")) return;
      if (target && node.contains(target)) return;
      node.hidePopover();
    }
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, []);
  return (
    <>
      <button
        ref={btn}
        type="button"
        popoverTarget={popId}
        className="h-7 shrink-0 rounded-sm border border-border px-1.5 text-xs text-muted hover:text-fg"
        data-testid="section-clone"
        data-gamepad-guard="destructive"
        aria-label={`Clone ${sectionName}`}
        title="Clone"
      >
        Clone
      </button>
      <div
        ref={pop}
        id={popId}
        popover="auto"
        role="dialog"
        aria-label={`Clone ${sectionName}`}
        data-testid="section-clone-pop"
        data-gamepad-guard="yes"
        className="fixed inset-auto m-0 w-auto rounded-md border border-border bg-surface p-2 text-fg shadow-lg"
        onToggle={(event) => {
          const toggle = event as ToggleEvent<HTMLDivElement>;
          if (toggle.newState !== "open" || !btn.current) return;
          setName(copySectionName(sectionName));
          setMessage("");
          placePopover(btn.current, event.currentTarget, 240);
        }}
      >
        <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted">Clone</p>
        <NamePrompt
          name={name}
          pending={save.isPending}
          message={message}
          onName={setName}
          onCopy={() => save.mutate()}
          onCancel={() => pop.current?.hidePopover()}
        />
      </div>
    </>
  );
}

/** Copies a section from another proposal on this shop. */
export function CopySectionFromProposal({
  job,
  onSaved,
  onError,
}: {
  job: Job;
  onSaved: (job: Job) => void;
  onError: (err: unknown) => void;
}) {
  const popId = useId().replace(/:/g, "");
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [sourceRef, setSourceRef] = useState("");
  const [sectionId, setSectionId] = useState(0);
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const sources = useQuery({
    queryKey: ["section-copy-sources", job.number],
    queryFn: () => listSectionCopySources({ data: { ref: job.number } }),
    enabled: open,
  });
  const picked = (sources.data ?? []).find((row) => row.number === sourceRef);
  const save = useMutation({
    mutationFn: () =>
      copySectionFromProposal({
        data: { ref: job.number, sourceRef, sourceSectionId: sectionId, name },
      }),
    onSuccess: (next) => {
      setMessage("");
      pop.current?.hidePopover();
      onSaved(next);
    },
    onError: (err) => {
      const text = err instanceof Error ? err.message : "Could not copy the section";
      setMessage(text);
      onError(err);
    },
  });
  useEffect(() => {
    function onScroll(event: Event) {
      const target = event.target instanceof Node ? event.target : null;
      const node = pop.current;
      if (!node?.matches(":popover-open")) return;
      if (target && node.contains(target)) return;
      node.hidePopover();
    }
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, []);
  return (
    <>
      <button
        ref={btn}
        type="button"
        popoverTarget={popId}
        className="h-8 rounded-sm px-2 text-xs text-muted hover:text-fg"
        data-testid="copy-section-from-proposal"
        aria-label="Copy section from another proposal"
        title="Copy section from another proposal"
      >
        Copy section
      </button>
      <div
        ref={pop}
        id={popId}
        popover="auto"
        role="dialog"
        aria-label="Copy section from another proposal"
        data-testid="copy-section-from-proposal-pop"
        className="fixed inset-auto m-0 w-auto rounded-md border border-border bg-surface p-2 text-fg shadow-lg"
        onToggle={(event) => {
          const toggle = event as ToggleEvent<HTMLDivElement>;
          setOpen(toggle.newState === "open");
          if (toggle.newState !== "open" || !btn.current) return;
          setMessage("");
          placePopover(btn.current, event.currentTarget, 280);
        }}
      >
        <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted">Copy section</p>
        <label className="block text-[10px] text-muted">
          Proposal
          <Select
            className="mt-1 h-7 text-xs"
            aria-label="Proposal"
            data-testid="copy-section-proposal"
            value={sourceRef}
            onChange={(event) => {
              setSourceRef(event.target.value);
              setSectionId(0);
              setName("");
            }}
          >
            <option value="">Choose</option>
            {(sources.data ?? []).map((row) => (
              <option key={row.number} value={row.number}>
                {row.number} · {row.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="mt-2 block text-[10px] text-muted">
          Section
          <Select
            className="mt-1 h-7 text-xs"
            aria-label="Section to copy"
            data-testid="copy-section-source"
            value={sectionId ? String(sectionId) : ""}
            onChange={(event) => {
              const id = Number(event.target.value);
              setSectionId(id);
              const section = picked?.sections.find((row) => row.id === id);
              setName(section ? copySectionName(section.name) : "");
            }}
          >
            <option value="">Choose</option>
            {(picked?.sections ?? []).map((section) => (
              <option key={section.id} value={section.id}>
                {section.name}
              </option>
            ))}
          </Select>
        </label>
        {sectionId ? (
          <div className="mt-2">
            <NamePrompt
              name={name}
              pending={save.isPending}
              message={message}
              onName={setName}
              onCopy={() => save.mutate()}
              onCancel={() => pop.current?.hidePopover()}
            />
          </div>
        ) : (
          <p className="mt-2 text-[10px] text-muted">
            {sources.isSuccess && (sources.data ?? []).length === 0 ? "No other proposal to copy." : "Pick a proposal and a section."}
          </p>
        )}
      </div>
    </>
  );
}
