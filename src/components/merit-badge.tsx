import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { celebrate } from "@/lib/motion";
import { formatDeviceDateTime } from "@/lib/clock-time";
import { badgeFace, MEDAL_COLOR, type BadgeTier } from "@/lib/merit-core";
import { listMyBadges, type EarnedBadge } from "@/lib/merit";

/** Device clock. Empty until mount so the server render cannot paint a zone name. */
export function DeviceStamp({ iso }: { iso: string }) {
  const [label, setLabel] = useState("");
  useEffect(() => {
    const date = new Date(iso);
    setLabel(Number.isNaN(date.getTime()) ? "" : formatDeviceDateTime(date));
  }, [iso]);
  return <time dateTime={iso}>{label}</time>;
}

export function MeritBadge({
  moduleId,
  tier,
  label,
  size = 28,
}: {
  moduleId: string;
  tier: BadgeTier;
  label: string;
  size?: number;
}) {
  const face = badgeFace(moduleId);
  const name = `${label} ${tier}`;
  return (
    <svg viewBox="0 0 32 36" width={size} height={size} role="img" aria-label={name} className="shrink-0">
      <title>{name}</title>
      <path d="M8 1 h5 l2 9 H10 Z" fill={face.ribbon} />
      <path d="M19 1 h5 l-2 9 h-5 Z" fill={face.ribbon} opacity="0.8" />
      <circle cx="16" cy="22" r="10" fill={MEDAL_COLOR[tier]} stroke="#1f1b16" strokeWidth="1" />
      <text x="16" y="25" textAnchor="middle" fontSize="7" fontWeight="700" fill="#1f1b16">
        {face.mark}
      </text>
    </svg>
  );
}

export function MeritMarks({ badges }: { badges: EarnedBadge[] }) {
  if (!badges.length) return <span className="text-xs text-muted">—</span>;
  return (
    <span className="flex flex-wrap gap-1" data-testid="merit-marks">
      {badges.map((badge) => (
        <MeritBadge key={badge.moduleId} moduleId={badge.moduleId} tier={badge.tier} label={badge.label} />
      ))}
    </span>
  );
}

/** Earned badges together on Home. */
export function HomeBadges() {
  const q = useQuery({ queryKey: ["my-badges"], queryFn: () => listMyBadges(), staleTime: 30_000 });
  const badges = q.data?.badges ?? [];
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!q.data) return;
    const ids = q.data.badges.map((badge) => badge.moduleId);
    if (seen.current == null) {
      seen.current = new Set(ids);
      return;
    }
    const added = ids.filter((id) => !seen.current?.has(id));
    for (const id of ids) seen.current.add(id);
    if (!added.length) return;
    setFresh(new Set(added));
    celebrate("badge");
  }, [q.data]);
  return (
    <section className="mt-4" data-testid="home-badges">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-sm font-semibold tracking-tight">Badges</h2>
        {q.data?.canSetThresholds ? (
          <Link to="/desk" search={{ pane: "modules" }} className="text-xs text-muted underline-offset-2 hover:underline">
            Set thresholds
          </Link>
        ) : null}
      </div>
      {badges.length ? (
        <ul className="mt-2 flex flex-wrap gap-3">
          {badges.map((badge) => (
            <li key={badge.moduleId} className={`flex items-center gap-1.5 text-xs${fresh.has(badge.moduleId) ? " crok-pulse rounded-md" : ""}`}>
              <MeritBadge moduleId={badge.moduleId} tier={badge.tier} label={badge.label} size={36} />
              <span>
                {badge.label}
                <span className="block capitalize text-muted">{badge.tier}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-xs text-muted">{q.isPending ? "Loading badges…" : "No badges yet."}</p>
      )}
    </section>
  );
}
