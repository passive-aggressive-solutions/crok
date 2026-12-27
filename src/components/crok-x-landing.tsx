import { useEffect, useRef, useState } from "react";
import { BarChart3, Briefcase, Calculator, Clock } from "lucide-react";
import { DemoSignup } from "@/components/demo-signup";
import { MarketingBento, ModuleStatus } from "@/components/marketing-bento";
import { MarketingFrame } from "@/components/marketing-frame";
import { industryDemoList } from "@/lib/industry-demo/registry";
import {
  DEFAULT_TAX_PERCENT,
  FEATURED_MODULE_IDS,
  SIGN_IN_STEPS,
  TOTAL_LAYERS,
  type FeaturedModuleId,
} from "@/lib/marketing-demo";
import { PUBLIC_CAREERS_HOST, publicModules, type PublicModule } from "@/lib/marketing-modules";
import { signInHref } from "@/lib/post-sign-in";

const CAREERS_URL = `https://${PUBLIC_CAREERS_HOST}`;

/**
 * Signed-out landing page. Module names and Live / Beta / Not open come from
 * the module registry (the same list /me and the rail use). No shop data.
 */
export function CrokXLanding({ search = "" }: { search?: string }) {
  const signIn = signInHref(search);
  const modules = publicModules();
  const featured = featuredModules(modules);
  const rest = modules.filter((mod) => !FEATURED_MODULE_IDS.includes(mod.id as FeaturedModuleId));
  const liveCount = modules.filter((mod) => mod.statusLabel === "Live").length;
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const rect = el.getBoundingClientRect();
        const vh = window.innerHeight || 1;
        const progress = Math.min(
          1,
          Math.max(0, (vh * 0.5 - rect.top) / (vh * 0.5 + rect.height * 0.25)),
        );
        const tiltX = 5 * (1 - progress);
        const tiltY = -7 * (1 - progress);
        el.style.transform = `perspective(1200px) rotateX(${tiltX.toFixed(2)}deg) rotateY(${tiltY.toFixed(2)}deg)`;
      });
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <MarketingFrame search={search} testId="marketing-home" page="home">
      <main id="content">
        <section className="mkt-hero" aria-labelledby="hero-title">
          <div className="mkt-mesh" aria-hidden="true">
            <span className="mkt-blob mkt-anim" />
            <span className="mkt-blob mkt-anim" />
            <span className="mkt-blob mkt-anim" />
            <div className="mkt-lines" />
          </div>
          <div className="mkt-wrap mkt-hero-grid">
            <div>
              <HeroMark />
              <p className="mkt-kicker">run clients. any os. browser only.</p>
              <h1 id="hero-title" className="mkt-h1 font-display">
                The shop desk.
              </h1>
              <p className="mkt-sub font-display">Company Repository of Knowledge</p>
              <p className="mkt-lede">
                CRM comes before the bid. Estimate writes it, and Accept opens the job. Time,
                expense, labor, and purchasing sit on that job. Account keeps the books. Report
                reads what happened. It runs on the shop server. Sign-in is required on every other
                page.
              </p>
              <div className="mkt-actions-row">
                <a className="mkt-btn mkt-btn-solid" href={signIn}>
                  Sign in
                </a>
                <a className="mkt-btn mkt-btn-ghost" href="#demo">
                  Try a demo
                </a>
                <a className="mkt-btn mkt-btn-ghost" href="#modules">
                  See the modules
                </a>
              </div>
            </div>
            <div>
              <div ref={stageRef} className="mkt-stage">
                <SampleFrame />
              </div>
              <p className="mkt-caption">
                Sample layout. Totals run direct, then overhead, then profit, then tax.
              </p>
            </div>
          </div>
        </section>

        <section className="mkt-section mkt-reveal" aria-labelledby="facts-heading">
          <div className="mkt-wrap">
            <h2 id="facts-heading" className="mkt-h2 font-display">
              Facts
            </h2>
            <p className="mkt-lede">Counted from the desk itself. No customer totals.</p>
            <div className="mkt-stats">
              <StatFigure
                value={liveCount}
                label="Live modules"
                detail="Open on the desk. Beta and not open stay marked."
                testId="stat-live"
              />
              <StatFigure
                value={SIGN_IN_STEPS}
                label="Sign-in steps"
                detail="Password, then the authenticator."
                testId="stat-steps"
              />
              <StatFigure
                value={TOTAL_LAYERS}
                label="Layers in a total"
                detail="Direct, then overhead, then profit, then tax."
                testId="stat-layers"
              />
              <StatFigure
                value={DEFAULT_TAX_PERCENT}
                decimals={2}
                label="Default tax percent"
                detail="Jefferson County, Kentucky. A shop can change it."
                testId="stat-tax"
              />
            </div>
          </div>
        </section>

        <section id="modules" className="mkt-section mkt-reveal" aria-labelledby="modules-heading">
          <div className="mkt-wrap">
            <h2 id="modules-heading" className="mkt-h2 font-display">
              Modules
            </h2>
            <p className="mkt-lede">
              The major desks. Status is the built-in one: Live and Beta open for people who have
              them. Not open is not built yet.
            </p>
            <MarketingBento modules={featured} />
          </div>
        </section>

        <section id="demo" className="mkt-section mkt-reveal" aria-labelledby="demo-heading">
          <div className="mkt-wrap">
            <h2 id="demo-heading" className="mkt-h2 font-display">
              Try a demo
            </h2>
            <p className="mkt-lede">
              Pick an industry. Confirm your email, then set up the authenticator the same way a
              shop account does. Your copy is private. It is removed 14 days after it is created,
              and it cannot email anyone but you.
            </p>
            <DemoSignup industries={industryDemoList()} />
          </div>
        </section>

        <section id="how" className="mkt-section mkt-reveal" aria-labelledby="how-heading">
          <div className="mkt-wrap mkt-how">
            <div>
              <h2 id="how-heading" className="mkt-h2 font-display">
                How it runs
              </h2>
              <ul className="mkt-points">
                <li>Self-hosted on the shop&apos;s own server.</li>
                <li>Browser only. Any operating system.</li>
                <li>Password, then the authenticator. The desk stays locked without it.</li>
                <li>
                  Local AI is beta: a private chat with a model on the shop server. Chats and images
                  stay on the shop server.
                </li>
              </ul>
            </div>
            <div className="mkt-panel">
              <h3 className="font-display">Open jobs</h3>
              <p className="mkt-lede">
                Public job listings are on{" "}
                <a className="mkt-text-link" href={CAREERS_URL}>
                  {PUBLIC_CAREERS_HOST}
                </a>
                . Resume posting is Coming soon.
              </p>
              <a className="mkt-btn mkt-btn-solid" href={signIn}>
                Sign in
              </a>
            </div>
          </div>
        </section>

        <section id="halo" className="mkt-section mkt-reveal" aria-labelledby="halo-heading">
          <div className="mkt-wrap">
            <article className="mkt-panel mkt-halo" data-testid="halo-coming-soon">
              <div className="mkt-halo-media">
                <img
                  src="/marketing/brilliant-labs-halo.webp"
                  alt="Brilliant Labs Halo smart glasses"
                  width={800}
                  height={550}
                  loading="lazy"
                  decoding="async"
                />
              </div>
              <div className="mkt-halo-copy">
                <p className="mkt-kicker">Coming soon</p>
                <h2 id="halo-heading" className="mkt-h2 font-display">
                  Coming Soon — Built on Halo
                </h2>
                <p className="mkt-lede">
                  A hands-free wearable companion with local captions, built on Brilliant Labs Halo
                  open-source smart glasses. Hardware availability is targeted for Q2 2027.
                </p>
                <a
                  className="mkt-text-link"
                  href="https://brilliant.xyz/products/halo"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Brilliant Labs Halo
                </a>
              </div>
            </article>
          </div>
        </section>

        <section id="rest" className="mkt-section mkt-reveal" aria-labelledby="rest-heading">
          <div className="mkt-wrap">
            <h2 id="rest-heading" className="mkt-h2 font-display">
              Also on the desk
            </h2>
            <p className="mkt-lede">The rest of the registry, with the same status words.</p>
            <ul className="mkt-rest">
              {rest.map((mod) => (
                <li key={mod.id}>
                  <article>
                    <div className="mkt-rest-top">
                      <h3 className="font-display">{mod.title}</h3>
                      <ModuleStatus label={mod.statusLabel} />
                    </div>
                    {mod.summary ? <p>{mod.summary}</p> : null}
                  </article>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>
    </MarketingFrame>
  );
}

/**
 * Original outlined word and detailed pot, scaled into the open corner.
 * Letters: public/crok-word.png from 201d316b (the crop of bb6094bf).
 * Pot: public/crok-pot.png from 3af8410e, with the black plate dropped.
 */
function HeroMark() {
  return (
    <div className="mkt-mark" role="img" aria-label="CROK">
      <img
        className="mkt-mark-word"
        src="/crok-word.png"
        alt=""
        width={965}
        height={400}
        decoding="async"
      />
      <img
        className="mkt-mark-pot"
        src="/crok-pot.png"
        alt=""
        width={204}
        height={188}
        decoding="async"
      />
    </div>
  );
}

function featuredModules(modules: readonly PublicModule[]): PublicModule[] {
  const byId = new Map(modules.map((mod) => [mod.id, mod]));
  const out: PublicModule[] = [];
  for (const id of FEATURED_MODULE_IDS) {
    const mod = byId.get(id);
    if (mod) out.push(mod);
  }
  return out;
}

function StatFigure({
  value,
  decimals = 0,
  label,
  detail,
  testId,
}: {
  value: number;
  decimals?: number;
  label: string;
  detail: string;
  testId: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(value);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        io.disconnect();
        const started = performance.now();
        const dur = 1100;
        const tick = (now: number) => {
          const p = Math.min(1, (now - started) / dur);
          const eased = 1 - (1 - p) ** 3;
          setShown(value * eased);
          if (p < 1) raf = requestAnimationFrame(tick);
          else setShown(value);
        };
        setShown(0);
        raf = requestAnimationFrame(tick);
      },
      { threshold: 0.45 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [value]);
  const text = decimals > 0 ? shown.toFixed(decimals) : String(Math.round(shown));
  const finalText = decimals > 0 ? value.toFixed(decimals) : String(value);
  return (
    <div className="mkt-stat" ref={ref}>
      <p className="mkt-stat-value font-display">
        <span className="sr-only">{finalText}</span>
        <span aria-hidden="true" data-testid={testId}>
          {text}
        </span>
      </p>
      <p className="mkt-stat-label">{label}</p>
      <p className="mkt-stat-detail">{detail}</p>
    </div>
  );
}

function SampleFrame() {
  return (
    <div className="mkt-frame" aria-hidden="true">
      <div className="mkt-frame-bar">
        <span className="mkt-dots">
          <i />
          <i />
          <i />
        </span>
        <span className="mkt-frame-name">CROK</span>
        <span className="mkt-sample">Sample</span>
      </div>
      <div className="mkt-frame-body">
        <div className="mkt-rail">
          <span className="is-on">
            <Calculator />
          </span>
          <span>
            <Briefcase />
          </span>
          <span>
            <Clock />
          </span>
          <span>
            <BarChart3 />
          </span>
        </div>
        <div className="mkt-sheet">
          <p className="mkt-jobno">000001-2026</p>
          <h2 className="font-display">Sample panel upgrade</h2>
          <p className="mkt-client">Sample client</p>
          <table className="mkt-lines-table">
            <tbody>
              <tr>
                <td>Labor</td>
                <td>640.00</td>
              </tr>
              <tr>
                <td>Material</td>
                <td>360.00</td>
              </tr>
            </tbody>
          </table>
          <table className="mkt-totals">
            <tbody>
              <tr>
                <td>Direct</td>
                <td>1,000.00</td>
              </tr>
              <tr>
                <td>Overhead</td>
                <td>100.00</td>
              </tr>
              <tr>
                <td>Profit</td>
                <td>165.00</td>
              </tr>
              <tr>
                <td>Tax</td>
                <td>104.00</td>
              </tr>
              <tr>
                <td>Total</td>
                <td>1,369.00</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
