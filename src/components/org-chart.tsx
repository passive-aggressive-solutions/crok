import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Briefcase,
  Calculator,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Code,
  Crown,
  Eye,
  Landmark,
  Monitor,
  MoreHorizontal,
  PenLine,
  Shield,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ContextMenu, menuPointFromButton, menuRowHandlers, type MenuPoint } from "@/components/ui/context-menu";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { loadOrgChart, moveOrgPerson } from "@/lib/org-chart";
import {
  ORG_PAPER,
  applyOrgView,
  clampZoom,
  fitScale,
  layoutOrgChart,
  orgCardHeight,
  orgChartOps,
  orgChartSvg,
  orgMoveError,
  orgPeopleShown,
  panToBox,
  personMatches,
  type DrawOp,
  type OrgColors,
  type OrgIcon,
  type OrgNode,
} from "@/lib/org-chart-core";

const ICONS: Record<OrgIcon, LucideIcon> = {
  crown: Crown,
  shield: Shield,
  code: Code,
  landmark: Landmark,
  briefcase: Briefcase,
  clipboard: ClipboardList,
  calculator: Calculator,
  eye: Eye,
  monitor: Monitor,
  pen: PenLine,
  users: Users,
};

function themeColors(): OrgColors {
  const style = getComputedStyle(document.documentElement);
  const pick = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    bg: pick("--color-bg", "#0c0e11"),
    card: pick("--color-surface", "#15181d"),
    border: pick("--color-border-strong", "#3a424c"),
    fg: pick("--color-fg", "#ececea"),
    muted: pick("--color-muted", "#8b9198"),
    line: pick("--color-border-strong", "#3a424c"),
  };
}

function paintOps(canvas: HTMLCanvasElement, ops: readonly DrawOp[], scale: number) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(scale, 0, 0, scale, 24 * scale, 24 * scale);
  ctx.lineWidth = 2;
  ctx.textBaseline = "alphabetic";
  for (const op of ops) {
    if (op.kind === "rect") {
      ctx.fillStyle = op.fill;
      ctx.strokeStyle = op.stroke;
      ctx.setLineDash(op.dash ? [6, 4] : []);
      ctx.beginPath();
      ctx.roundRect(op.x, op.y, op.w, op.h, 8);
      ctx.fill();
      if (op.stroke !== op.fill) ctx.stroke();
    } else if (op.kind === "line") {
      ctx.strokeStyle = op.stroke;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(op.x1, op.y1);
      ctx.lineTo(op.x2, op.y2);
      ctx.stroke();
    } else if (op.kind === "circle") {
      ctx.fillStyle = op.fill;
      ctx.strokeStyle = op.stroke;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(op.x, op.y, op.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillStyle = op.fill;
      ctx.font = `${op.weight} ${op.size}px "IBM Plex Sans", sans-serif`;
      ctx.textAlign = op.size <= 9 ? "center" : "left";
      ctx.fillText(op.text, op.x, op.y);
    }
  }
}

function printSvg(svg: string) {
  const frame = document.createElement("iframe");
  frame.title = "Org chart";
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (!doc) {
    frame.remove();
    return;
  }
  doc.open();
  doc.write(
    `<!doctype html><html><head><title>Org chart</title><style>body{margin:0} @page{margin:12mm}</style></head><body>${svg}</body></html>`,
  );
  doc.close();
  frame.contentWindow?.focus();
  frame.contentWindow?.print();
  window.setTimeout(() => frame.remove(), 1500);
}

function releaseCollapsed(nodes: readonly OrgNode[], collapsed: ReadonlySet<string>, query: string): Set<string> {
  if (!query.trim()) return new Set(collapsed);
  const by = new Map(nodes.map((node) => [node.slug, node]));
  const next = new Set(collapsed);
  for (const node of nodes) {
    if (!node.people.some((person) => personMatches(person.name, query))) continue;
    let parent = node.parentSlug;
    const seen = new Set<string>();
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      next.delete(parent);
      parent = by.get(parent)?.parentSlug ?? null;
    }
  }
  return next;
}

/** Company roles, top rank first, with the people each role is applied to. */
export function OrgChart() {
  const qc = useQueryClient();
  const chartQ = useQuery({ queryKey: ["org-chart"], queryFn: () => loadOrgChart() });
  const payload = chartQ.data;
  const nodes = useMemo(() => payload?.nodes ?? [], [payload]);
  const canArrange = payload?.canArrange === true;
  const links = useMemo(() => payload?.people ?? [], [payload]);
  const [query, setQuery] = useState("");
  const [hideEmpty, setHideEmpty] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [view, setView] = useState({ x: 24, y: 16, scale: 1 });
  const [menu, setMenu] = useState<{ personId: number; point: MenuPoint } | null>(null);
  const [moveFor, setMoveFor] = useState<number | null>(null);
  const [supervisorPick, setSupervisorPick] = useState("");
  const [moveNote, setMoveNote] = useState("");
  const dragging = useRef<number | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const userMoved = useRef(false);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  const released = useMemo(() => releaseCollapsed(nodes, collapsed, query), [nodes, collapsed, query]);
  const opened = useMemo(() => applyOrgView(nodes, { hideEmpty, collapsed: new Set() }), [nodes, hideEmpty]);
  const visible = useMemo(() => applyOrgView(nodes, { hideEmpty, collapsed: released }), [nodes, hideEmpty, released]);
  const staff = nodes.some((node) => node.kind === "manager" || node.kind === "group");
  const layout = useMemo(() => layoutOrgChart(visible, expanded, { coequalRoots: staff }), [visible, expanded, staff]);
  const branch = useMemo(() => {
    const count = new Map<string, number>();
    for (const node of opened) {
      if (!node.parentSlug) continue;
      count.set(node.parentSlug, (count.get(node.parentSlug) ?? 0) + 1);
    }
    return count;
  }, [opened]);
  const at = useMemo(() => new Map(layout.nodes.map((place) => [place.slug, place])), [layout]);

  const fit = useCallback(() => {
    const el = viewportRef.current;
    if (!el || layout.width <= 0) return;
    const rect = el.getBoundingClientRect();
    const scale = fitScale(layout.width, layout.height, rect.width, rect.height);
    userMoved.current = false;
    setView({
      scale,
      x: Math.max(12, (rect.width - layout.width * scale) / 2),
      y: Math.max(12, (rect.height - layout.height * scale) / 2),
    });
  }, [layout.width, layout.height]);

  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const apply = () => {
      if (userMoved.current) return;
      fit();
    };
    apply();
    const watch = new ResizeObserver(apply);
    watch.observe(el);
    return () => watch.disconnect();
  }, [fit]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const pointX = event.clientX - rect.left;
      const pointY = event.clientY - rect.top;
      userMoved.current = true;
      setView((current) => {
        const scale = clampZoom(current.scale * (event.deltaY < 0 ? 1.08 : 0.92));
        const ratio = scale / current.scale;
        return {
          scale,
          x: pointX - (pointX - current.x) * ratio,
          y: pointY - (pointY - current.y) * ratio,
        };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    const needle = query.trim();
    if (!needle) return;
    const hit = visible.find((node) => node.people.some((person) => personMatches(person.name, needle)));
    const place = hit ? at.get(hit.slug) : undefined;
    const el = viewportRef.current;
    if (!place || !el) return;
    const rect = el.getBoundingClientRect();
    userMoved.current = true;
    setView((current) => ({ ...current, ...panToBox(rect.width, rect.height, current.scale, place) }));
  }, [query, visible, at]);

  function toggleBranch(slug: string) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  }

  function togglePeople(slug: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  }

  const move = useMutation({
    mutationFn: moveOrgPerson,
    onSuccess: async () => {
      setMoveNote("Saved");
      setMoveFor(null);
      setMenu(null);
      await qc.invalidateQueries({ queryKey: ["org-chart"] });
    },
    onError: (err) => setMoveNote(err instanceof Error ? err.message : "Could not move that person"),
  });

  function dropSupervisor(node: OrgNode): number | null {
    if (node.kind === "manager") return node.leadId ?? null;
    return node.leadId ?? null;
  }

  function tryMove(employeeId: number, supervisorId: number | null) {
    const problem = orgMoveError(links, employeeId, supervisorId);
    if (problem) {
      setMoveNote(problem);
      return;
    }
    setMoveNote("");
    move.mutate({ data: { employeeId, supervisorEmployeeId: supervisorId } });
  }

  const moving = links.find((person) => person.id === moveFor);
  const managers = nodes.filter((node) => node.kind === "manager" && node.leadId != null);
  const moveChoices = moving
    ? [
        { id: "", label: "No manager" },
        ...managers
          .filter((node) => orgMoveError(links, moving.id, node.leadId ?? null) == null)
          .map((node) => ({ id: String(node.leadId), label: node.label })),
      ]
    : [];

  function exportPng() {
    const colors = themeColors();
    const ops = orgChartOps(visible, layout, query, colors, expanded);
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil((layout.width + 48) * scale);
    canvas.height = Math.ceil((layout.height + 48) * scale);
    paintOps(canvas, ops, scale);
    const link = document.createElement("a");
    link.href = canvas.toDataURL("image/png");
    link.download = "org-chart.png";
    link.click();
  }

  function exportPrint() {
    printSvg(orgChartSvg(visible, layout, query, ORG_PAPER, expanded));
  }

  const message = chartQ.isPending
    ? "Loading…"
    : chartQ.isError
      ? chartQ.error instanceof Error
        ? chartQ.error.message
        : "Couldn't load the org chart."
        : nodes.length === 0
        ? "No people on this shop yet."
        : "";

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="org-chart">
      <div data-testid="org-toolbar" className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2">
        <label className="flex items-center gap-2">
          <span className="text-sm text-muted">Find</span>
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Name"
            aria-label="Find a person"
            data-help="org-search"
            data-testid="org-search"
            className="w-44"
          />
        </label>
        <Button type="button" variant="secondary" size="md" data-testid="org-zoom-out" onClick={() => {
          userMoved.current = true;
          setView((current) => ({ ...current, scale: clampZoom(current.scale / 1.15) }));
        }}>
          Zoom out
        </Button>
        <Button type="button" variant="secondary" size="md" data-testid="org-zoom-in" onClick={() => {
          userMoved.current = true;
          setView((current) => ({ ...current, scale: clampZoom(current.scale * 1.15) }));
        }}>
          Zoom in
        </Button>
        <Button type="button" variant="secondary" size="md" data-help="org-fit" data-testid="org-fit" onClick={() => fit()}>
          Fit
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="md"
          aria-pressed={hideEmpty}
          data-testid="org-hide-empty"
          onClick={() => setHideEmpty((current) => !current)}
        >
          {hideEmpty ? "Show empty roles" : "Hide empty roles"}
        </Button>
        <span data-help="org-export" className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" size="md" data-testid="org-print" onClick={exportPrint}>
            Print
          </Button>
          <Button type="button" variant="secondary" size="md" data-testid="org-png" onClick={exportPng}>
            PNG
          </Button>
        </span>
      </div>
      <div
        ref={viewportRef}
        data-help="org-chart"
        data-testid="org-viewport"
        className="relative min-h-0 min-w-0 flex-1 cursor-grab overflow-hidden active:cursor-grabbing max-md:h-[calc(100dvh-12rem)] max-md:min-h-[20rem] max-md:flex-none"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          if ((event.target as HTMLElement).closest("button, input, a, label, select, [data-org-person]")) return;
          drag.current = { x: event.clientX, y: event.clientY, ox: view.x, oy: view.y };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!start) return;
          userMoved.current = true;
          setView((current) => ({
            ...current,
            x: start.ox + event.clientX - start.x,
            y: start.oy + event.clientY - start.y,
          }));
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
      >
        {message ? <p className="px-3 py-6 text-sm text-muted">{message}</p> : null}
        {layout.width > 0 ? (
          <div
            data-testid="org-chart-world"
            data-scale={view.scale}
            className="absolute left-0 top-0"
            style={{
              width: layout.width,
              height: layout.height,
              transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
              transformOrigin: "0 0",
            }}
          >
            <svg
              className="absolute left-0 top-0 text-fg"
              width={layout.width}
              height={layout.height}
              aria-hidden
            >
              {layout.edges.map((edge, index) => (
                <line
                  key={index}
                  x1={edge.x1}
                  y1={edge.y1}
                  x2={edge.x2}
                  y2={edge.y2}
                  stroke="currentColor"
                  strokeWidth={2}
                />
              ))}
            </svg>
            <div role="tree" aria-label="Org chart">
              {visible.map((node) => {
                const place = at.get(node.slug);
                if (!place) return null;
                const Icon = ICONS[node.icon];
                const kids = branch.get(node.slug) ?? 0;
                const closed = released.has(node.slug);
                const shown = orgPeopleShown(node.people.length, expanded.has(node.slug));
                const matched = node.people.some((person) => personMatches(person.name, query));
                const height = orgCardHeight(node.people.length, node.empty, expanded.has(node.slug));
                return (
                  <article
                    key={node.slug}
                    role="treeitem"
                    aria-expanded={kids > 0 ? !closed : undefined}
                    aria-label={`${node.label}, ${node.caption ?? `rank ${node.level}`}${node.empty ? ", empty" : ""}`}
                    onDragOver={(event) => {
                      if (!canArrange || dragging.current == null || (node.kind !== "manager" && node.kind !== "group")) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const id = dragging.current;
                      dragging.current = null;
                      if (!canArrange || id == null || (node.kind !== "manager" && node.kind !== "group")) return;
                      if (node.kind === "manager" && node.leadId === id) return;
                      tryMove(id, dropSupervisor(node));
                    }}
                    data-testid={`org-card-${node.slug}`}
                    data-empty={node.empty ? "true" : "false"}
                    data-match={matched ? "true" : "false"}
                    className={cn(
                      "absolute box-border flex flex-col rounded-md border-2 bg-surface px-3 py-2 text-fg",
                      node.kind === "group" || node.empty ? "border-dashed border-border-strong" : "border-border-strong",
                      node.empty && "opacity-80",
                      matched && "outline outline-2 outline-offset-2 outline-fg",
                    )}
                    style={{ left: place.x, top: place.y, width: place.w, height }}
                  >
                    <div className="flex items-start gap-2">
                      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <h2 className="truncate text-sm font-semibold">{node.label}</h2>
                        <p className="text-[11px] font-medium text-muted">{node.caption ?? `Rank ${node.level}`}</p>
                      </div>
                      {kids > 0 ? (
                        <button
                          type="button"
                          className="grid size-11 shrink-0 place-items-center rounded-md text-fg hover:bg-raised"
                          aria-label={closed ? `Expand ${node.label}` : `Collapse ${node.label}`}
                          data-testid={`org-collapse-${node.slug}`}
                          onClick={() => toggleBranch(node.slug)}
                        >
                          {closed ? <ChevronRight aria-hidden className="size-4" /> : <ChevronDown aria-hidden className="size-4" />}
                        </button>
                      ) : null}
                    </div>
                    {node.empty ? (
                      <p className="mt-2 text-xs font-semibold text-muted">Empty</p>
                    ) : (
                      <ul className={cn("mt-1 min-h-0", node.kind === "group" ? "grid grid-cols-2 gap-x-2" : "")}>
                        {node.people.slice(0, shown).map((person) => {
                          const hit = personMatches(person.name, query);
                          const note = [
                            person.office,
                            person.alsoIn.length ? `also in ${person.alsoIn.join(", ")}` : "",
                            hit ? "Match" : "",
                          ]
                            .filter(Boolean)
                            .join(" · ");
                          return (
                            <li
                              key={person.id}
                              data-org-person=""
                              data-testid={`org-person-${person.id}`}
                              aria-label={person.name}
                              draggable={canArrange}
                              className="flex h-9 min-w-0 items-center gap-1 overflow-hidden"
                              onDragStart={(event) => {
                                dragging.current = person.id;
                                event.dataTransfer.setData("text/plain", String(person.id));
                                event.dataTransfer.effectAllowed = "move";
                                event.stopPropagation();
                              }}
                              onDragEnd={() => {
                                dragging.current = null;
                              }}
                              {...(canArrange
                                ? menuRowHandlers((point) => setMenu({ personId: person.id, point }))
                                : {})}
                            >
                              <span
                                aria-hidden
                                className="grid size-7 shrink-0 place-items-center rounded-full border border-border bg-raised text-[11px] font-semibold"
                              >
                                {person.initials}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm leading-4">{node.kind === "manager" ? person.office || "Manager" : person.name}</span>
                                {node.kind === "manager" ? null : note ? (
                                  <span className="block truncate text-[11px] text-muted">{note}</span>
                                ) : null}
                              </span>
                              {canArrange ? (
                                <button
                                  type="button"
                                  className="grid size-7 shrink-0 place-items-center rounded-sm text-fg hover:bg-raised"
                                  aria-label={`Move ${person.name}`}
                                  onClick={(event) => setMenu({ personId: person.id, point: menuPointFromButton(event) })}
                                >
                                  <MoreHorizontal aria-hidden className="size-4" />
                                </button>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {shown < node.people.length ? (
                      <button
                        type="button"
                        className="mt-1 h-9 text-left text-xs font-semibold text-fg"
                        onClick={() => togglePeople(node.slug)}
                      >
                        {node.people.length - shown} more
                      </button>
                    ) : null}
                    {matched ? <p className="sr-only">Match</p> : null}
                  </article>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
      {moveNote ? (
        <p className="px-3 pb-2 text-sm text-muted" role="status">
          {moveNote}
        </p>
      ) : null}
      {menu && canArrange ? (
        <ContextMenu
          x={menu.point.clientX}
          y={menu.point.clientY}
          items={[
            {
              id: "move",
              label: "Move under a manager",
              onSelect: () => {
                setMoveFor(menu.personId);
                setSupervisorPick("");
                setMoveNote("");
              },
            },
          ]}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {moveFor != null ? (
        <Dialog label="Move under a manager" onClose={() => setMoveFor(null)}>
          <p className="text-sm font-medium">Move under a manager</p>
          <div>
            <Label htmlFor="org-move-manager">Manager</Label>
            <Select
              id="org-move-manager"
              className="mt-1 w-fit"
              value={supervisorPick}
              onChange={(event) => setSupervisorPick(event.target.value)}
            >
              {moveChoices.map((choice) => (
                <option key={choice.id || "none"} value={choice.id}>
                  {choice.label}
                </option>
              ))}
            </Select>
          </div>
          <Button
            type="button"
            size="sm"
            disabled={move.isPending}
            onClick={() => tryMove(moveFor, supervisorPick ? Number(supervisorPick) : null)}
          >
            {move.isPending ? "Saving…" : "Save"}
          </Button>
        </Dialog>
      ) : null}
    </div>
  );
}
