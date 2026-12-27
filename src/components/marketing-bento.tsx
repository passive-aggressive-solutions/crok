import { useEffect, useRef } from "react";
import {
  BarChart3,
  Box,
  Briefcase,
  Calculator,
  Clock,
  MessageCircle,
  ShoppingCart,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import { PUBLIC_CAREERS_HOST, type PublicModule } from "@/lib/marketing-modules";
import { FEATURED_KICKERS, FEATURED_TITLES, type FeaturedModuleId } from "@/lib/marketing-demo";

const CAREERS_URL = `https://${PUBLIC_CAREERS_HOST}`;

const ICONS: Record<FeaturedModuleId, LucideIcon> = {
  estimate: Calculator,
  job: Briefcase,
  time: Clock,
  material: ShoppingCart,
  recruit: UserPlus,
  storage: Box,
  chat: MessageCircle,
  report: BarChart3,
};

export function ModuleStatus({ label }: { label: string }) {
  const kind = label === "Live" ? "live" : label === "Beta" ? "beta" : "closed";
  return (
    <span className={`mkt-pill mkt-pill-${kind}`}>
      <i aria-hidden="true" />
      {label}
    </span>
  );
}

/**
 * Featured modules as a mixed bento. Each clip slot holds a still render with a short,
 * muted, seamless loop on top (public/marketing/modules/<id>.webp, .webm, .mp4). The loop
 * only plays while the tile is on screen and never for reduced-motion or data-saver
 * viewers, who keep the still. Keep data-clip-audio="muted" and do not add sound.
 */
export function MarketingBento({ modules }: { modules: readonly PublicModule[] }) {
  return (
    <ul className="mkt-bento">
      {modules.map((mod) => {
        const id = mod.id as FeaturedModuleId;
        const Icon = ICONS[id] ?? Briefcase;
        return (
          <li key={mod.id} className={`tile-${mod.id}`}>
            <article className="mkt-tile" data-module={mod.id}>
              <div
                className="mkt-clip"
                data-clip-slot={mod.id}
                data-clip-audio="muted"
                data-clip-loop="true"
                aria-hidden="true"
              >
                <TileMedia id={id} />
              </div>
              <div className="mkt-tile-body">
                <div className="mkt-tile-top">
                  <span className="mkt-ico">
                    <Icon aria-hidden="true" />
                  </span>
                  <ModuleStatus label={mod.statusLabel} />
                </div>
                <p className="mkt-kicker-sm">{FEATURED_KICKERS[id]}</p>
                <h3>{FEATURED_TITLES[id]}</h3>
                {mod.summary ? <p className="mkt-sum">{mod.summary}</p> : null}
                {mod.id === "recruit" ? (
                  <p className="mkt-sum">
                    Open jobs are listed at{" "}
                    <a className="mkt-text-link" href={CAREERS_URL}>
                      {PUBLIC_CAREERS_HOST}
                    </a>
                    .
                  </p>
                ) : null}
              </div>
            </article>
          </li>
        );
      })}
    </ul>
  );
}

const MEDIA_ROOT = "/marketing/modules";

/** Still first, loop only when the tile is on screen and the viewer has not asked for less motion. */
function TileMedia({ id }: { id: FeaturedModuleId }) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (conn?.saveData) return;
    if (typeof IntersectionObserver === "undefined") return;
    const watch = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) void video.play().catch(() => undefined);
          else video.pause();
        }
      },
      { rootMargin: "80px" },
    );
    watch.observe(video);
    return () => watch.disconnect();
  }, []);

  return (
    <video
      ref={ref}
      className="mkt-media"
      poster={`${MEDIA_ROOT}/${id}.webp`}
      muted
      loop
      playsInline
      preload="none"
      disablePictureInPicture
      disableRemotePlayback
      tabIndex={-1}
      aria-hidden="true"
      width={960}
      height={id === "estimate" || id === "storage" || id === "chat" ? 960 : 540}
    >
      <source src={`${MEDIA_ROOT}/${id}.webm`} type="video/webm" />
      <source src={`${MEDIA_ROOT}/${id}.mp4`} type="video/mp4" />
    </video>
  );
}
