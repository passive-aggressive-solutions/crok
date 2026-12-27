import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { LabShareLinks } from "@/components/lab-share-links";
import { LAB_NORTHLINE_SWITCH, LAB_SITES_PATH, LAB_SPEED_NOTE, LAB_VARIANTS } from "@/lib/lab-sites-core";
import { LAB_THUMBS } from "@/lib/lab-sites-thumbs";

type Rule = { why?: string; find: string; replace: string };

/** The logo mark rule is a long SVG string. Show a short label instead. */
function shown(text: string): string {
  if (text.startsWith("<svg")) return "(logo mark SVG)";
  if (text.startsWith("<div data-lab-switch")) return "(lab switch to v2, then </body>)";
  return text === "" ? "(nothing)" : text;
}

function RulesTable() {
  const rules = useQuery({
    queryKey: ["lab-sites-rules"],
    queryFn: async (): Promise<Rule[]> => {
      const res = await fetch(`${LAB_SITES_PATH}/preview/replacements.json`, { credentials: "same-origin" });
      if (!res.ok) throw new Error("Could not read the replacement map.");
      const map = (await res.json()) as { replacements?: Rule[] };
      return map.replacements ?? [];
    },
    staleTime: 60_000,
  });
  if (rules.isPending) return <p className="text-sm text-muted">Reading the map…</p>;
  if (rules.isError) return <p className="text-sm text-danger">Could not read the replacement map.</p>;
  return (
    <div className="overflow-x-auto rounded-sm border border-border">
      <table className="w-full min-w-[40rem] text-left text-sm" data-testid="lab-sites-rules">
        <thead className="bg-raised text-xs uppercase tracking-wide text-muted">
          <tr>
            <th className="px-3 py-2 font-medium">Find</th>
            <th className="px-3 py-2 font-medium">Replace with</th>
            <th className="px-3 py-2 font-medium">What it is</th>
          </tr>
        </thead>
        <tbody>
          {rules.data.map((r, i) => (
            <tr key={i} className="border-t border-border align-top">
              <td className="px-3 py-2 font-mono text-xs">{shown(r.find)}</td>
              <td className="px-3 py-2 font-mono text-xs">{shown(r.replace)}</td>
              <td className="px-3 py-2 text-muted">{r.why ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Flip between the current Northline clone and the v2 concept in one frame. Both are same-origin, owner-gated files,
 * so the frame needs nothing new from the server.
 */
function NorthlineSwitch() {
  const [id, setId] = useState<string>(LAB_NORTHLINE_SWITCH[1]!.id);
  const src = `${LAB_SITES_PATH}/${id}/`;
  return (
    <section className="mt-6" data-testid="lab-preview-switch">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Northline: current site or v2</h2>
        <div className="inline-flex rounded-sm border border-border p-0.5" role="group" aria-label="Northline version">
          {LAB_NORTHLINE_SWITCH.map((a) => (
            <button
              key={a.id}
              type="button"
              aria-pressed={id === a.id}
              onClick={() => setId(a.id)}
              className={`h-8 rounded-sm px-3 text-sm font-medium ${id === a.id ? "bg-primary text-primary-fg" : "text-muted hover:text-fg"}`}
              data-testid={`lab-preview-switch-${a.id}`}
            >
              {a.label}
            </button>
          ))}
          <a href={src} target="_blank" rel="noopener noreferrer" className="ml-1 inline-flex h-8 items-center px-2 text-sm text-muted hover:text-fg">
            Open in a tab
          </a>
        </div>
      </div>
      <iframe
        key={id}
        src={src}
        title={`Northline ${id === "preview" ? "current site" : "v2 concept"}`}
        className="mt-2 h-[70vh] w-full rounded-md border border-border bg-white"
      />
    </section>
  );
}

/**
 * Hidden gallery of the demo sites. Owner only: the route gate returns a 404 for anyone else, and the
 * site files themselves are served by an owner-gated handler. Not linked from any menu.
 */
export function LabSitesPage() {
  // Title and robots are set here, not in the route's head, so a denied request renders exactly like an unknown address.
  useEffect(() => {
    const before = document.title;
    document.title = "Sample sites";
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => {
      document.title = before;
      meta.remove();
    };
  }, []);
  return (
    <AppShell>
      <div className="mx-auto w-full max-w-5xl" data-testid="lab-sites-page">
        <h1 className="font-display text-2xl font-semibold tracking-tight">Sample sites</h1>
        <p className="mt-1 text-sm text-muted" data-testid="lab-sites-speed">
          {LAB_SPEED_NOTE}
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {LAB_VARIANTS.map((v) => (
            <article key={v.id} className="flex flex-col overflow-hidden rounded-md border border-border bg-raised" data-testid={`lab-card-${v.id}`}>
              <img
                src={LAB_THUMBS[v.id]}
                alt={`${v.title}, home page`}
                width={480}
                height={300}
                className="aspect-[8/5] w-full border-b border-border object-cover"
              />
              <div className="flex flex-1 flex-col gap-2 p-3">
                <h2 className="text-base font-semibold leading-tight">{v.title}</h2>
                <p className="flex-1 text-sm text-muted">{v.blurb}</p>
                <div>
                  <a
                    href={`${LAB_SITES_PATH}/${v.id}/`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-9 items-center justify-center rounded-sm bg-primary px-3 text-sm font-medium text-primary-fg hover:opacity-90"
                  >
                    Open
                  </a>
                </div>
              </div>
            </article>
          ))}
        </div>
        <NorthlineSwitch />
        <LabShareLinks />
        <section className="mt-6">
          <h2 className="text-base font-semibold">How the Northline preview is made</h2>
          <p className="mb-2 mt-1 text-sm text-muted">
            Same files as the sample site, one find-and-replace pass over them. No photos or logo files are copied. The map lives in lab-sites/preview-replacements.json and runs with scripts/lab-sites.mjs.
          </p>
          <RulesTable />
        </section>
      </div>
    </AppShell>
  );
}
