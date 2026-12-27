import { useRouter } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Briefcase, CornerDownLeft, FileText, Package, Search } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ListSkeleton } from "@/components/skeleton";
import {
  COMMAND_JOB_ID,
  COMMAND_JOB_NUMBER,
  COMMAND_PART,
  type CommandHit,
  type CommandKind,
} from "@/lib/command-bar-core";
import { searchCommand } from "@/lib/command-bar";
import { cn } from "@/lib/cn";

const ICONS: Record<CommandKind, typeof Search> = {
  screen: Search,
  estimate: FileText,
  job: Briefcase,
  part: Package,
};

const GROUP: Record<CommandKind, string> = {
  screen: "Screens",
  estimate: "Estimates",
  job: "Jobs",
  part: "Parts",
};

function openCommand() {
  window.dispatchEvent(new Event("crok-command"));
}

/** Desktop launcher. The bar itself listens for Cmd-K / Ctrl-K. */
export function CommandLaunch() {
  return (
    <button
      type="button"
      data-testid="command-launch"
      className="glass-card hidden h-9 items-center gap-2 rounded-full border border-border px-3 text-sm text-muted hover:text-fg md:inline-flex"
      onClick={openCommand}
    >
      <Search className="size-4" aria-hidden />
      Search
      <kbd className="rounded-sm border border-border px-1.5 text-[10px] text-subtle">⌘K</kbd>
    </button>
  );
}

export function openCommandBar() {
  openCommand();
}

export function CommandBar() {
  const router = useRouter();
  const titleId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [sent, setSent] = useState("");
  const [active, setActive] = useState(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((value) => !value);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("crok-command", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("crok-command", onOpen);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setQ("");
    setSent("");
    setActive(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSent(q.trim()), 120);
    return () => window.clearTimeout(timer);
  }, [q]);

  const search = useQuery({
    queryKey: ["command-bar", sent],
    queryFn: () => searchCommand({ data: { q: sent } }),
    enabled: open,
    staleTime: 5_000,
  });
  const hits = search.data ?? [];

  useEffect(() => {
    setActive(0);
  }, [sent, hits.length]);

  function go(hit: CommandHit) {
    try {
      if (hit.kind === "job") {
        sessionStorage.setItem(COMMAND_JOB_ID, hit.id);
        sessionStorage.setItem(COMMAND_JOB_NUMBER, hit.hint);
      } else if (hit.kind === "part") {
        sessionStorage.setItem(COMMAND_PART, hit.label);
      }
    } catch {
      /* private mode */
    }
    setOpen(false);
    void router.navigate({ href: hit.href });
  }

  if (!open) return null;
  let lastGroup = "";
  return (
    <div className="crok-command-backdrop" onMouseDown={() => setOpen(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="command-bar"
        className="crok-command glass-card"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            setOpen(false);
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive((index) => Math.min(hits.length - 1, index + 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((index) => Math.max(0, index - 1));
          } else if (event.key === "Enter" && hits[active]) {
            event.preventDefault();
            go(hits[active]);
          }
        }}
      >
        <h2 id={titleId} className="sr-only">
          Search CROK
        </h2>
        <label className="flex items-center gap-2 border-b border-border px-3">
          <Search className="size-4 shrink-0 text-muted" aria-hidden />
          <input
            ref={inputRef}
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder="Screens, estimates, jobs, parts"
            aria-label="Search screens, estimates, jobs, and parts"
            className="h-11 min-w-0 flex-1 bg-transparent text-sm outline-none"
          />
        </label>
        <div className="max-h-[min(24rem,60dvh)] overflow-y-auto p-2" role="listbox" aria-label="Results">
          {search.isPending ? <ListSkeleton rows={4} label="Searching" /> : null}
          {search.isError ? <p className="px-2 py-3 text-sm text-danger">Couldn't search. Try again.</p> : null}
          {!search.isPending && !search.isError && hits.length === 0 ? (
            <p className="px-2 py-3 text-sm text-muted">Nothing you can open matches.</p>
          ) : null}
          {hits.map((hit, index) => {
            const Icon = ICONS[hit.kind];
            const heading = GROUP[hit.kind] !== lastGroup ? GROUP[hit.kind] : "";
            lastGroup = GROUP[hit.kind];
            return (
              <div key={`${hit.kind}-${hit.id}-${hit.href}`}>
                {heading ? <p className="px-2 pb-1 pt-2 text-[10px] font-medium uppercase tracking-wide text-muted">{heading}</p> : null}
                <button
                  type="button"
                  role="option"
                  aria-selected={index === active}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm",
                    index === active ? "bg-raised" : "hover:bg-raised",
                  )}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => go(hit)}
                >
                  <Icon className="size-4 shrink-0 text-muted" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{hit.label}</span>
                    <span className="block truncate text-xs text-muted">{hit.hint}</span>
                  </span>
                  <CornerDownLeft className="size-3.5 shrink-0 text-subtle" aria-hidden />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
