import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, GripVertical, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { HomeBadges } from "@/components/merit-badge";
import { MeTabs } from "@/components/me-tabs";
import { MyApprovals } from "@/components/my-approvals";
import { PtoHome } from "@/components/pto-home";
import { SaveStatus } from "@/components/save/save-status";
import { widgetDef, type WidgetCtx } from "@/components/me-widgets";
import { useClientNow } from "@/components/use-client-now";
import { Button } from "@/components/ui/button";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { formatLocalDate, greetingLocal } from "@/lib/clock-time";
import { cn } from "@/lib/cn";
import {
  defaultLayout,
  moveWidget,
  setWidgetOn,
  setWidgetSettings,
  type HomeLayout,
  type WidgetId,
  type WidgetSettings,
} from "@/lib/home-layout";
import { getHomeLayout, saveHomeLayout, type HomePrefs } from "@/lib/home-prefs";
import { PHONE_TAPS } from "@/lib/tap";

/**
 * The last card stretches across whatever its row has left, so an odd count
 * never leaves a hole: 2 columns (md): last odd card spans 2; 3 columns (xl):
 * a lone last card spans 3, a pair's second card spans 2.
 */
const FILL_LAST_ROW =
  "md:max-xl:[&>:last-child:nth-child(odd)]:col-span-2 xl:[&>:last-child:nth-child(3n+1)]:col-span-3 xl:[&>:last-child:nth-child(3n+2)]:col-span-2";

/** S-12 ME: the signed-in user's homepage, a grid of widgets they choose. */
export const Route = createFileRoute("/me/")({ component: MeHome });

const SAVE_DELAY_MS = 700;

type SaveState = "idle" | "saving" | "saved" | "error";

/** Local layout state with debounced server saves (flushed on leave). */
function useHomeLayout() {
  const qc = useQueryClient();
  const prefsQ = useQuery({ queryKey: ["home-layout"], queryFn: () => getHomeLayout(), staleTime: 60_000 });
  const [layout, setLayout] = useState<HomeLayout | null>(null);
  const [status, setStatus] = useState<SaveState>("idle");
  const latest = useRef<HomeLayout | null>(null);
  const pending = useRef<HomeLayout | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const alive = useRef(true);

  useEffect(() => {
    if (prefsQ.data && !latest.current) {
      latest.current = prefsQ.data.layout;
      setLayout(prefsQ.data.layout);
    }
  }, [prefsQ.data]);

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    if (alive.current) setStatus("saving");
    try {
      await saveHomeLayout({ data: { layout: next } });
      if (alive.current) setStatus(pending.current ? "saving" : "saved");
    } catch {
      pending.current ??= next;
      if (alive.current) setStatus("error");
    }
  }, []);

  const commit = useCallback(
    (fn: (cur: HomeLayout) => HomeLayout) => {
      const cur = latest.current;
      if (!cur) return;
      const next = fn(cur);
      latest.current = next;
      pending.current = next;
      qc.setQueryData<HomePrefs>(["home-layout"], (old) => ({
        layout: next,
        saved: true,
        updatedAt: old?.updatedAt ?? null,
      }));
      if (!alive.current) {
        void flush();
        return;
      }
      setLayout(next);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), SAVE_DELAY_MS);
    },
    [flush, qc],
  );

  useEffect(() => {
    alive.current = true;
    const onHide = () => void flush();
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      alive.current = false;
      void flush();
    };
  }, [flush]);

  return { prefsQ, layout, status, commit, retry: flush };
}

function MeHome() {
  const { user } = useCurrentUserState();
  const now = useClientNow(1000);
  const first = (user?.displayName || "").trim().split(/\s+/)[0];
  const { prefsQ, layout, status, commit, retry } = useHomeLayout();
  const [customizing, setCustomizing] = useState(false);
  const [expanded, setExpanded] = useState<WidgetId | null>(null);

  const ctx: WidgetCtx = {
    customize: (id) => {
      setCustomizing(true);
      setExpanded(id);
    },
  };
  const updateSettings = <K extends WidgetId>(id: K, next: WidgetSettings[K]) =>
    commit((cur) => setWidgetSettings(cur, id, next));

  const on = layout ? layout.widgets.filter((w) => w.on) : [];

  return (
    <AppShell>
      <div data-testid="me-home" className={PHONE_TAPS}>
        <MeTabs />
        {/* Pane width, not the window. A narrow split keeps the heading on its
            own row so Customize can sit under it; a wide pane keeps the button
            on the right. */}
        <div className="@container flex flex-wrap items-end gap-3">
          <div className="min-w-0 w-full @min-[36rem]:w-auto @min-[36rem]:flex-1" data-help="me-greeting">
            <h1 className="font-display text-3xl font-semibold tracking-tight">
              {now ? `${greetingLocal(now)}${first ? `, ${first}` : ""}.` : first ? `${first}.` : "\u00a0"}
            </h1>
            <p className="mt-1 text-sm text-muted">
              {now ? `${formatLocalDate(now, { weekday: "long", month: "long", day: "numeric" })}. ` : ""}
              Your own corner of CROK: only you see what is here.
            </p>
          </div>
          <SaveNote status={status} retry={() => void retry()} />
          <Button
            type="button"
            size="sm"
            variant={customizing ? "primary" : "secondary"}
            onClick={() => setCustomizing((v) => !v)}
            disabled={!layout}
            data-testid="me-customize"
            aria-expanded={customizing}
          >
            <SlidersHorizontal className="size-4" aria-hidden />
            {customizing ? "Done" : "Customize"}
          </Button>
        </div>

        <HomeBadges />
        <PtoHome />
        <MyApprovals />

        {prefsQ.isError && !layout ? (
          <p className="mt-6 text-sm text-muted">
            Your homepage did not load.{" "}
            <button type="button" className="text-fg underline-offset-2 hover:underline" onClick={() => prefsQ.refetch()}>
              Try again
            </button>
          </p>
        ) : null}
        {!layout && prefsQ.isPending ? <p className="mt-6 text-sm text-muted">Loading your homepage…</p> : null}

        {layout && customizing ? (
          <CustomizePanel
            layout={layout}
            expanded={expanded}
            setExpanded={setExpanded}
            commit={commit}
            updateSettings={updateSettings}
            close={() => setCustomizing(false)}
          />
        ) : null}

        {layout ? (
          on.length ? (
            <div className={`mt-6 grid gap-5 md:grid-cols-2 xl:grid-cols-3 ${FILL_LAST_ROW}`} data-testid="me-grid">
              {on.map(({ id }) => (
                <WidgetCard key={id} id={id} layout={layout} ctx={ctx} updateSettings={updateSettings} />
              ))}
            </div>
          ) : (
            <p className="mt-8 text-sm text-muted">
              Every widget is off.{" "}
              <button type="button" className="text-fg underline-offset-2 hover:underline" onClick={() => setCustomizing(true)}>
                Customize
              </button>{" "}
              to turn some on.
            </p>
          )
        ) : null}
      </div>
    </AppShell>
  );
}

function SaveNote({ status, retry }: { status: SaveState; retry: () => void }) {
  return <SaveStatus status={status} onRetry={retry} testId="me-saved" />;
}

function WidgetCard<K extends WidgetId>({
  id,
  layout,
  ctx,
  updateSettings,
}: {
  id: K;
  layout: HomeLayout;
  ctx: WidgetCtx;
  updateSettings: (id: K, next: WidgetSettings[K]) => void;
}) {
  const def = widgetDef(id);
  const Render = def.Render;
  return (
    <section className="flex min-w-0 flex-col rounded-xl border border-border bg-surface p-4" data-testid={`widget-${id}`}>
      <div className="mb-3">
        <h2 className="font-display text-lg font-semibold tracking-tight">{def.title}</h2>
      </div>
      <div className="min-w-0 flex-1">
        <Render settings={layout.settings[id]} update={(next) => updateSettings(id, next)} ctx={ctx} />
      </div>
    </section>
  );
}

function CustomizePanel({
  layout,
  expanded,
  setExpanded,
  commit,
  updateSettings,
  close,
}: {
  layout: HomeLayout;
  expanded: WidgetId | null;
  setExpanded: (id: WidgetId | null) => void;
  commit: (fn: (cur: HomeLayout) => HomeLayout) => void;
  updateSettings: <K extends WidgetId>(id: K, next: WidgetSettings[K]) => void;
  close: () => void;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const n = layout.widgets.length;
  return (
    <section className="mt-6 rounded-xl border border-border-strong bg-surface p-4" data-testid="me-customize-panel">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-lg font-semibold tracking-tight">Customize your homepage</h2>
          <p className="text-sm text-muted">Turn widgets on or off, drag or use the arrows to reorder. Changes save on their own.</p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            if (window.confirm("Put the homepage back to the default widgets? Your notes and links are kept.")) {
              commit((cur) => ({ ...defaultLayout(), settings: cur.settings }));
            }
          }}
        >
          <RotateCcw className="size-4" aria-hidden />
          Reset layout
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={close} aria-label="Close customize">
          <X className="size-4" aria-hidden />
          Done
        </Button>
      </div>
      <ol className="mt-4 divide-y divide-border rounded-sm border border-border">
        {layout.widgets.map((w, i) => {
          const def = widgetDef(w.id);
          const Editor = def.Editor;
          const open = expanded === w.id;
          return (
            <li
              key={w.id}
              data-testid={`customize-${w.id}`}
              onDragOver={(e) => {
                if (drag == null) return;
                e.preventDefault();
                setOver(i);
              }}
              onDragLeave={() => setOver((o) => (o === i ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                if (drag != null) commit((cur) => moveWidget(cur, drag, i));
                setDrag(null);
                setOver(null);
              }}
              className={cn("bg-surface", over === i && drag !== i && "ring-1 ring-inset ring-primary", drag === i && "opacity-50")}
            >
              <div
                className="flex items-center gap-2 px-2 py-2"
                draggable
                onDragStart={(e) => {
                  setDrag(i);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", w.id);
                }}
                onDragEnd={() => {
                  setDrag(null);
                  setOver(null);
                }}
              >
                <GripVertical className="size-4 shrink-0 cursor-grab text-subtle" aria-hidden />
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 max-sm:min-h-10">
                  <input
                    type="checkbox"
                    checked={w.on}
                    onChange={(e) => commit((cur) => setWidgetOn(cur, w.id, e.target.checked))}
                    data-testid={`toggle-${w.id}`}
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{def.title}</span>
                    <span className="block truncate text-xs text-muted">{def.blurb}</span>
                  </span>
                </label>
                {Editor ? (
                  <button
                    type="button"
                    className={cn("rounded-sm px-2 py-1 text-xs", open ? "bg-raised text-fg" : "text-muted hover:text-fg")}
                    onClick={() => setExpanded(open ? null : w.id)}
                    aria-expanded={open}
                    data-testid={`settings-${w.id}`}
                  >
                    Settings
                  </button>
                ) : null}
                <button
                  type="button"
                  className="rounded-sm p-1 text-muted hover:text-fg disabled:opacity-30"
                  disabled={i === 0}
                  onClick={() => commit((cur) => moveWidget(cur, i, i - 1))}
                  aria-label={`Move ${def.title} up`}
                >
                  <ChevronUp className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  className="rounded-sm p-1 text-muted hover:text-fg disabled:opacity-30"
                  disabled={i === n - 1}
                  onClick={() => commit((cur) => moveWidget(cur, i, i + 1))}
                  aria-label={`Move ${def.title} down`}
                >
                  <ChevronDown className="size-4" aria-hidden />
                </button>
              </div>
              {open && Editor ? (
                <div className="border-t border-border bg-bg/40 px-4 py-3">
                  <EditorFor id={w.id} layout={layout} updateSettings={updateSettings} />
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function EditorFor<K extends WidgetId>({
  id,
  layout,
  updateSettings,
}: {
  id: K;
  layout: HomeLayout;
  updateSettings: (id: K, next: WidgetSettings[K]) => void;
}) {
  const def = widgetDef(id);
  const Editor = def.Editor;
  if (!Editor) return null;
  return <Editor settings={layout.settings[id]} update={(next) => updateSettings(id, next)} ctx={{ customize: () => {} }} />;
}
