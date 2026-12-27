import { useEffect, useRef, type ReactNode } from "react";
import { Moon, Sun } from "lucide-react";
import { MARKETING_THEME_KEY } from "@/lib/marketing-demo";
import { PUBLIC_CAREERS_HOST } from "@/lib/marketing-modules";
import { signInHref } from "@/lib/post-sign-in";

const CAREERS_URL = `https://${PUBLIC_CAREERS_HOST}`;

const THEME_BOOT = `try{var t=localStorage.getItem(${JSON.stringify(MARKETING_THEME_KEY)});if(t==="light"||t==="dark")document.documentElement.setAttribute("data-marketing-theme",t);}catch(e){}`;

/**
 * Shared chrome for the signed-out marketing pages (home and /hardware).
 * The same nav is the phone grid and the wide bar.
 */
export function MarketingFrame({
  children,
  search = "",
  testId,
  page,
}: {
  children: ReactNode;
  search?: string;
  testId: string;
  page: "home" | "hardware";
}) {
  const signIn = signInHref(search);
  const onHome = page === "home";
  const rootRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const host = rootRef.current;
    if (!host) return;
    const nodes = [...host.querySelectorAll(".mkt-reveal")];
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || typeof IntersectionObserver === "undefined") {
      for (const node of nodes) node.classList.add("is-in");
      return;
    }
    const vh = window.innerHeight || 1;
    for (const node of nodes) {
      const rect = node.getBoundingClientRect();
      if (rect.top < vh * 0.92 && rect.bottom > 0) node.classList.add("is-in");
    }
    document.documentElement.classList.add("mkt-motion");
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add("is-in");
          io.unobserve(entry.target);
        }
      },
      { threshold: 0.16, rootMargin: "0px 0px -8% 0px" },
    );
    for (const node of nodes) {
      if (!node.classList.contains("is-in")) io.observe(node);
    }
    return () => {
      io.disconnect();
      document.documentElement.classList.remove("mkt-motion");
    };
  }, []);

  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const apply = () => {
      document.documentElement.style.setProperty(
        "--app-header",
        `${el.getBoundingClientRect().height}px`,
      );
    };
    apply();
    const watch = new ResizeObserver(apply);
    watch.observe(el);
    return () => {
      watch.disconnect();
      document.documentElement.style.removeProperty("--app-header");
    };
  }, []);

  return (
    <div id="top" ref={rootRef} data-testid={testId} className="mkt">
      <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      <a className="mkt-skip" href="#content">
        Skip to content
      </a>
      <header ref={headerRef} className="mkt-header">
        <div className="mkt-bar">
          <a className="mkt-logo" href={onHome ? "#top" : "/"}>
            CROK
          </a>
          <nav className="mkt-nav" aria-label="Page">
            <a href="/hardware" aria-current={page === "hardware" ? "page" : undefined}>
              Hardware requirements
            </a>
            <a href={onHome ? "#modules" : "/#modules"}>Modules</a>
            <a href={onHome ? "#demo" : "/#demo"}>Try a demo</a>
            <a href={onHome ? "#how" : "/#how"}>How it runs</a>
            <a href={CAREERS_URL}>Careers</a>
          </nav>
          <div className="mkt-actions">
            <button
              type="button"
              className="mkt-theme"
              aria-label="Color theme"
              onClick={toggleTheme}
            >
              <Sun className="mkt-when-dark" aria-hidden="true" />
              <Moon className="mkt-when-light" aria-hidden="true" />
            </button>
            <a className="mkt-btn mkt-btn-solid" href={signIn}>
              Sign in
            </a>
          </div>
        </div>
      </header>
      {children}
      <footer className="mkt-wrap mkt-foot">
        <p>CROK · Company Repository of Knowledge</p>
        <nav aria-label="Footer">
          <a href={signIn}>Sign in</a>
          <a href={CAREERS_URL}>Careers</a>
        </nav>
      </footer>
      <noscript
        dangerouslySetInnerHTML={{
          __html: "<style>.mkt-reveal{opacity:1!important;transform:none!important}</style>",
        }}
      />
    </div>
  );
}

function toggleTheme() {
  const root = document.documentElement;
  const explicit = root.getAttribute("data-marketing-theme");
  const current =
    explicit === "light" || explicit === "dark"
      ? explicit
      : window.matchMedia("(prefers-color-scheme: light)").matches
        ? "light"
        : "dark";
  const next = current === "light" ? "dark" : "light";
  root.setAttribute("data-marketing-theme", next);
  try {
    localStorage.setItem(MARKETING_THEME_KEY, next);
  } catch {
    /* storage off */
  }
}
