import { useRouterState } from "@tanstack/react-router";
import { applyLook } from "@/lib/look";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { useAssistExtras } from "@/components/assistant-panel";
import { CrokHelper } from "@/components/crok-helper";
import { EstimateFinder } from "@/components/estimate-finder";
import { estimateFinderInHeader, showsEstimateFinder } from "@/lib/estimate-finder-core";
import { BannerBar } from "@/components/banner-bar";
import { ShowcaseBanner } from "@/components/showcase-banner";
import { MfgBellButton, useMfgBrowserNotices } from "@/components/mfg-notices";
import { MintDesk } from "@/components/mint-desk";
import { LabHotspot } from "@/components/lab-hotspot";
import { CommandBar, CommandLaunch, openCommandBar } from "@/components/command-bar";
import { ShopSwitcher } from "@/components/shop-switcher";
import { ConfettiLayer } from "@/components/confetti";
import { GamepadHost } from "@/components/gamepad-host";
import { DemoDays } from "@/components/demo-days";
import { AppGrid, MobileNavBar, NavDrawer, NavRail, navShellClass, useNavHotkeys } from "@/components/nav-rail";
import {
  EmbedShell,
  PageSplitControls,
  PageSplitRow,
  useEmbeddedPane,
  usePageSplit,
  useSplitSessionBeacon,
} from "@/components/page-split";
import { useNavMenuPin } from "@/components/use-nav-menu-pin";
import { useNavPins } from "@/components/use-nav-pins";
import { ReplaceHref } from "@/components/replace-href";
import { ChatBus } from "@/components/chat-bus";
import { ChatLive } from "@/components/chat-live";
import { ThemeRoot } from "@/components/theme-root";
import { mfaHrefFor, signInHrefFor } from "@/lib/post-sign-in";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { cn } from "@/lib/cn";
import { DEFAULT_MY_ACCESS, myAccess, type AccessLevel, type MyAccess } from "@/lib/access";
import { LAZY_LOAD_TIMEOUT_MS, loadWithTimeout } from "@/lib/chunk-reload";
import { getJob } from "@/lib/jobs";
import { mfaStatus } from "@/lib/mfa";
import { moduleForPath, type ChromeModule } from "@/lib/modules";
import { diagnosticsRead } from "@/lib/install-ops";
import { activeModuleId, headerModules, modulePages, NAV_RAIL_DESKTOP_MQ, navRailOffsetPx, pageAllowedFor, railCandidates, type NavPage } from "@/lib/nav-rail";
import { getRackHealth } from "@/lib/pings";
import { getApprovalCount } from "@/lib/approvals";
import { getPurchaseCount } from "@/lib/job-materials";
import { getEstimateSignoffCount } from "@/lib/estimate-signoff";
import { APPROVALS_COUNT_KEY } from "@/components/approval-chip";
import { authClient } from "@/lib/auth/client";
import { revokedSessionGoesToSignIn } from "@/lib/auth/session-live";
import { canOpenScreen, screenForPath } from "@/lib/screens";
import { documentInSplit } from "@/components/use-pane-embed";
import { openWindowsPopup, useWindowsStatus } from "@/lib/windows-popup";
import { getDesktopPrefs } from "@/lib/desktop-prefs";
import { LAST_ESTIMATE_KEY, MFA_STORE_KEY, readStored, removeStored } from "@/lib/legacy-keys";

/** Signed-in column. Header controls and the cards share this width. */
const PAGE_COLUMN = "w-full min-w-0 max-w-[88rem]";

export function AppShell({ children, fill }: { children: ReactNode; fill?: boolean }) {
  useSplitSessionBeacon();
  const { user, isPending } = useCurrentUserState();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });

  if (isPending) {
    return (
      <div className="min-h-dvh bg-bg">
        <div className="max-w-[88rem] px-4 py-8">
          <p className="font-display text-xl font-semibold tracking-tight">Crok Estimate</p>
          <p className="mt-1 text-sm text-muted">Loading desk…</p>
        </div>
      </div>
    );
  }
  if (!user) return <ReplaceHref href={signInHrefFor(pathname, searchStr)} />;
  if (user.isDevFallback) {
    return (
      <SignedInShell pathname={pathname} displayName={user.displayName} fill={fill}>
        {children}
      </SignedInShell>
    );
  }
  return (
    <MfaGate>
      <SignedInShell pathname={pathname} displayName={user.displayName} fill={fill}>
        {children}
      </SignedInShell>
    </MfaGate>
  );
}

function mfaStored() {
  try {
    return readStored(sessionStorage, MFA_STORE_KEY) || undefined;
  } catch {
    return undefined;
  }
}

function MfaGate({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const token = mfaStored();
  const q = useQuery({
    queryKey: ["mfa", token || ""],
    queryFn: () => mfaStatus({ data: { token } }),
    staleTime: 10_000,
  });
  if (q.isPending) {
    return (
      <div className="min-h-dvh bg-bg">
        <div className="max-w-[88rem] px-4 py-8">
          <p className="font-display text-xl font-semibold tracking-tight">CROK</p>
          <p className="mt-1 text-sm text-muted">Checking the shop lock…</p>
        </div>
      </div>
    );
  }
  if (q.isError && revokedSessionGoesToSignIn(q.error instanceof Error ? q.error.message : "")) {
    void authClient.getSession();
    return <ReplaceHref href={signInHrefFor(pathname, searchStr)} />;
  }
  if (q.isError || !q.data?.verified) return <ReplaceHref href={mfaHrefFor(pathname, searchStr)} />;
  return <>{children}</>;
}

function SignedInShell({
  pathname,
  displayName,
  fill,
  children,
}: {
  pathname: string;
  displayName: string | null;
  fill?: boolean;
  children: ReactNode;
}) {
  const { user: signedIn } = useCurrentUserState();

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.register("/crok-sw.js", { scope: "/" }).catch(() => undefined);
  }, []);

  // Create on sign-in: make sure this user has a My Files cubby (once per browser session, off the critical path).
  const cubbyUser = signedIn && !signedIn.isDevFallback ? signedIn.id : "";
  useEffect(() => {
    if (!cubbyUser) return;
    const key = `crok-cubby-ensured:${cubbyUser}`;
    try {
      if (sessionStorage.getItem(key)) return;
    } catch {
      return;
    }
    let timer = 0;
    let gone = false;
    // Quiet retries. A missed office ticket stays in this feature. It must not reload the app.
    const attempt = (left: number) => {
      timer = window.setTimeout(() => {
        if (gone) return;
        void loadWithTimeout(import("@/lib/office-docs"), LAZY_LOAD_TIMEOUT_MS, "Office docs")
          .then(async (docs) => {
            if (!(await docs.officeAutosaveReady())) {
              try {
                sessionStorage.setItem(key, "1");
              } catch {
                /* unconfigured: stay quiet, and don't ask again this session */
              }
              return;
            }
            const cubby = await loadWithTimeout(import("@/lib/cubby"), LAZY_LOAD_TIMEOUT_MS, "My Files");
            await cubby.ensureCubby();
            try {
              sessionStorage.setItem(key, "1");
            } catch {
              /* stored or not, the cubby call already succeeded */
            }
          })
          .catch(() => {
            if (gone || left <= 0) return;
            attempt(left - 1);
          });
      }, left === 2 ? 3000 : 4000);
    };
    attempt(2);
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [cubbyUser]);
  const [selectedRef, setSelectedRef] = useState("");
  const routeMatch = pathname.match(/^\/jobs\/([^/]+)/);
  const routeRef = routeMatch ? decodeURIComponent(routeMatch[1]) : "";

  useEffect(() => {
    if (routeRef) {
      sessionStorage.setItem(LAST_ESTIMATE_KEY, routeRef);
      setSelectedRef(routeRef);
      return;
    }
    const stored = readStored(sessionStorage, LAST_ESTIMATE_KEY) ?? "";
    if (stored) setSelectedRef(stored);
  }, [routeRef]);

  const jobQ = useQuery({
    queryKey: ["job", selectedRef],
    queryFn: () => getJob({ data: { ref: selectedRef } }),
    enabled: Boolean(selectedRef),
  });
  useEffect(() => {
    if (jobQ.isError && selectedRef && !routeRef) {
      removeStored(sessionStorage, LAST_ESTIMATE_KEY);
      setSelectedRef("");
    }
  }, [jobQ.isError, selectedRef, routeRef]);
  const accessQ = useQuery({
    queryKey: ["my-access"],
    queryFn: () => myAccess(),
    staleTime: 30_000,
  });
  const access = accessQ.data ?? DEFAULT_MY_ACCESS;
  // An empty access record is not this person's menu. Wait until the server
  // answers before painting modules, so the phone drawer does not flash Me only.
  const [modulesReady, setModulesReady] = useState(false);
  useEffect(() => {
    if (accessQ.isSuccess || accessQ.isError) setModulesReady(true);
  }, [accessQ.isSuccess, accessQ.isError]);
  const moduleAccess = access.access;
  const current = jobQ.data
    ? {
        number: jobQ.data.number,
        name: jobQ.data.name,
        client: jobQ.data.client,
        status: jobQ.data.status,
        year: jobQ.data.year,
        pmOwner: jobQ.data.pmOwner,
      }
    : null;
  const hasEstimate = Boolean(current?.number);
  const showFinder = showsEstimateFinder(pathname) && estimateFinderInHeader(pathname);

  useAssistExtras({ hasEstimate, printNudge: false });

  return (
      <ShellInner
        pathname={pathname}
        fill={fill}
        fullName={(displayName || "").trim()}
        imageUrl={signedIn?.profileImageUrl ?? null}
        persistPins={Boolean(signedIn && !signedIn.isDevFallback)}
        access={access}
        moduleAccess={moduleAccess}
        modulesReady={modulesReady}
        showFinder={showFinder}
      >
        {children}
      </ShellInner>
  );
}


function ShellInner({
  pathname,
  fill,
  fullName,
  imageUrl,
  persistPins,
  access,
  moduleAccess,
  modulesReady,
  showFinder,
  children,
}: {
  pathname: string;
  fill?: boolean;
  fullName: string;
  imageUrl: string | null;
  persistPins: boolean;
  access: MyAccess;
  moduleAccess: Record<string, AccessLevel>;
  modulesReady: boolean;
  showFinder: boolean;
  children: ReactNode;
}) {
  const inferred = moduleForPath(pathname);
  const [chrome, setChrome] = useState<ChromeModule>(() =>
    inferred === "keep" ? "estimate" : inferred,
  );
  useEffect(() => {
    const next = moduleForPath(pathname);
    if (next !== "keep") setChrome(next);
  }, [pathname]);
  const onDeploys = pathname.startsWith("/diagnostics/deploys");
  const onDiag = pathname.startsWith("/diagnostics") && !onDeploys;
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const embed = useEmbeddedPane(searchStr);
  const split = usePageSplit(embed);
  const mods = modulesReady
    ? headerModules({
        isOwner: access.isOwner,
        isDeveloper: access.isDeveloper,
        access: moduleAccess,
        moduleStatus: access.moduleStatus,
        canEnterCrokpit: access.canEnterCrokpit,
        role: access.role,
        installOps: access.installOps,
        grants: access.grants,
        disabledModules: new Set(access.disabledModules ?? []),
      })
    : [];
  const activeId = activeModuleId(pathname, searchStr, mods);
  const pinState = useNavPins(railCandidates(mods).map((m) => m.id), persistPins);
  const menuPin = useNavMenuPin(persistPins);
  const deskQ = useQuery({
    queryKey: ["desktop-prefs"],
    queryFn: () => getDesktopPrefs(),
    staleTime: 30_000,
  });
  useMfgBrowserNotices();
  const mint = deskQ.data?.style === "mint";
  const illustrated = deskQ.data?.style === "illustrated";
  useEffect(() => {
    if (!deskQ.isSuccess) return;
    applyLook(illustrated ? "illustrated" : null);
  }, [illustrated, deskQ.isSuccess]);
  const [showDesktop, setShowDesktop] = useState(false);
  useEffect(() => {
    if (!mint) setShowDesktop(false);
  }, [mint]);
  const [gridOpen, setGridOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  useNavHotkeys({ setGrid: setGridOpen, setDrawer: setDrawerOpen, enabled: !embed });
  useEffect(() => {
    setGridOpen(false);
    setDrawerOpen(false);
  }, [pathname, searchStr]);
  const headerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const apply = () => {
      document.documentElement.style.setProperty("--app-header", `${el.getBoundingClientRect().height}px`);
    };
    apply();
    const watch = new ResizeObserver(apply);
    watch.observe(el);
    return () => watch.disconnect();
  }, [pathname, onDiag, fill, activeId]);
  const crokpitShut = chrome === "crok" && !access.canEnterCrokpit;
  const windowsQ = useWindowsStatus();
  // Windows is optional per company: hidden unless the module is on, Guacamole is configured and this user may open it.
  const windowsShown = Boolean(windowsQ.data?.allowed);
  const here = screenForPath(pathname, searchStr);
  const rack = useQuery({
    queryKey: ["rack-health"],
    queryFn: () => getRackHealth(),
    enabled: diagnosticsRead({
      role: access.role,
      isOwner: access.isOwner,
      isDeveloper: access.isDeveloper,
    }),
    refetchInterval: 8000,
    refetchOnWindowFocus: true,
  });
  const rackFault = Boolean(rack.data?.fault);
  const rackReason = rack.data?.reason || "";
  const screenOk =
    crokpitShut ||
    !here ||
    canOpenScreen(
      {
        isOwner: access.isOwner,
        isDeveloper: access.isDeveloper,
        role: access.role,
        access: moduleAccess,
        grants: access.grants,
        installOps: access.installOps,
      },
      here,
    );
  const pageViewer = {
    isOwner: access.isOwner,
    isDeveloper: access.isDeveloper,
    role: access.role,
    access: moduleAccess,
    grants: access.grants,
    installOps: access.installOps,
  };
  function pageAllowed(page: NavPage) {
    return pageAllowedFor(page, pageViewer);
  }

  const pagesByModule: Record<string, NavPage[]> = {};
  for (const mod of mods) {
    const shut = mod.id === "crok" && (mod.locked || crokpitShut);
    pagesByModule[mod.id] = modulePages(mod.id, { windowsShown, crokpitShut: shut }).filter(pageAllowed);
  }

  function onOpenPage(page: NavPage) {
    if (page.id !== "apps-windows" || windowsQ.data?.signinError) return;
    // A split already has a pane for this page. A popup would cover the others.
    if (documentInSplit()) return;
    void openWindowsPopup();
  }

  // Approvals badge: a count on the phone bar when something is waiting. The Approvals page itself stays in the grid.
  const approvalsQ = useQuery({
    queryKey: APPROVALS_COUNT_KEY,
    queryFn: () => getApprovalCount(),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const purchaseQ = useQuery({
    queryKey: ["purchase-count"],
    queryFn: () => getPurchaseCount(),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const signoffQ = useQuery({
    queryKey: ["estimate-signoff-count"],
    queryFn: () => getEstimateSignoffCount(),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const pendingApprovals =
    (signoffQ.data?.estimates ?? 0) +
    (approvalsQ.data?.weeks ?? 0) + (approvalsQ.data?.receipts ?? 0) + (approvalsQ.data?.pto ?? 0) + (purchaseQ.data?.approve ?? 0);
  const navProps = {
    modules: mods,
    activeId,
    pins: pinState.pins,
    pagesByModule,
    pathname,
    searchStr,
    fullName,
    imageUrl,
    onMe: activeId === "me",
    rackFault,
    rackReason,
    modulesReady,
    onOpenPage,
  };

  useLayoutEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia(NAV_RAIL_DESKTOP_MQ);
    const apply = () => {
      const railPx = navRailOffsetPx(mq.matches, menuPin.pinned);
      root.style.setProperty("--nav-rail-offset", `${mint ? 0 : railPx}px`);
    };
    apply();
    mq.addEventListener("change", apply);
    return () => {
      mq.removeEventListener("change", apply);
      root.style.removeProperty("--nav-rail-offset");
    };
  }, [menuPin.pinned, mint]);

  const shellStyle = {
    gridTemplateColumns: "var(--nav-rail-offset, 0px) minmax(0, 1fr)",
  } as CSSProperties;
  const wide = split.shown || split.adoptedMain != null;

  if (embed) {
    return (
      <EmbedShell
        fill={fill}
        pathname={pathname}
        screenNo={here?.no}
        showFinder={showFinder && chrome === "estimate" && !onDiag}
      >
        {screenOk ? children : <p className="text-sm text-muted">This screen is off for your role.</p>}
      </EmbedShell>
    );
  }

  const page = (
    <>
      <main
        className={cn(
          wide ? "w-full min-w-0 max-w-none" : PAGE_COLUMN,
          "px-3 sm:px-4",
          fill ? "app-main-fill flex min-h-0 flex-1 flex-col overflow-hidden py-2" : "py-4 sm:py-6",
          "relative",
        )}
      >
        {/* Sample-sites egg: owner-only, invisible, kept inside main's top padding so it never covers the tab row. */}
        <LabHotspot className={fill ? "left-3 top-0 h-2 w-20 sm:left-4" : "left-3 top-0 h-4 w-20 sm:left-4 sm:h-6"} />
        {screenOk ? children : <p className="text-sm text-muted">This screen is off for your role.</p>}
      </main>
      {here ? (
        <footer className={cn("no-print relative z-10 flex justify-end px-3 pb-1 sm:px-4", wide ? "w-full" : PAGE_COLUMN, fill && "shrink-0")}>
          <ScreenTag no={here.no} pathname={pathname} />
        </footer>
      ) : null}
      <CrokHelper screen={here} search={searchStr} hidden={onDiag || !screenOk} />
      <PhoneSaveHost />
    </>
  );

  return (
    <div
      className={cn(navShellClass(fill || wide), "crok-shell", wide && "overflow-hidden")}
      style={shellStyle}
      data-desktop-style={mint ? "mint" : illustrated ? "illustrated" : "classic"}
      data-show-desktop={showDesktop ? "true" : "false"}
    >
      <ThemeRoot lockGraphite={pathname === "/"} />
      {mint ? null : (
      <NavRail
        {...navProps}
        gridOpen={gridOpen}
        onGrid={() => {
          setDrawerOpen(false);
          setGridOpen((open) => !open);
        }}
        menuPinned={menuPin.pinned}
        menuPinReady={menuPin.ready}
        onToggleMenuPin={menuPin.toggle}
        menuPinStatus={menuPin.status}
        onRetryMenuPin={menuPin.retry}
      />
      )}
      <div
        ref={split.columnRef}
        className={cn(
          "crok-column row-start-1 flex min-w-0 max-w-full flex-col overflow-x-clip max-md:col-span-full md:[grid-column:2]",
          (fill || wide) && "min-h-0",
          wide && "h-full overflow-hidden",
        )}
      >
        <header ref={headerRef} className={cn("glass-bar no-print z-30 w-full min-w-0 max-w-full shrink-0 overflow-x-hidden", !(fill || wide) && "sticky top-0")}>
          <div data-testid="desktop-top-bar" className="hidden min-w-0 md:block">
            {/* Same column as the cards. The job line stays with Revisions, Save, and Search. Desk tabs use the space under that line. An empty host hides. */}
            <div className={cn(wide ? "w-full min-w-0" : PAGE_COLUMN, "@container/topbar flex flex-col px-3 py-1 sm:px-4")}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 @min-[80rem]/topbar:flex-nowrap">
                <div id="estimate-identity-host" className="peer min-w-0 max-w-full flex-1 basis-full empty:hidden @min-[80rem]/topbar:basis-0" />
                <div data-testid="desktop-header-actions" className="ml-auto flex shrink-0 items-center gap-2">
                  <div id="estimate-revisions-desktop" className="flex shrink-0 items-center gap-1 empty:hidden" />
                  <div id="estimate-save-desktop" className="flex shrink-0 items-center empty:hidden" />
                  {mint ? null : <MfgBellButton />}
                  <ShopSwitcher />
                  <CommandLaunch />
                  <PageSplitControls api={split} modules={mods} pathname={pathname} searchStr={searchStr} />
                </div>
              </div>
              <div id="estimate-tabs-host" data-testid="estimate-tabs-host" className="min-w-0 max-w-full empty:hidden" />
            </div>
          </div>
          {mint ? null : (
          <MobileNavBar
            gridOpen={gridOpen}
            drawerOpen={drawerOpen}
            pendingApprovals={pendingApprovals}
            onGrid={() => {
              setDrawerOpen(false);
              setGridOpen((open) => !open);
            }}
            onDrawer={() => {
              setGridOpen(false);
              setDrawerOpen((open) => !open);
            }}
            onSearch={openCommandBar}
          />
          )}
          {showFinder && chrome === "estimate" && !onDiag ? (
            <div className="border-b border-border bg-bg/80">
              <div className="min-w-0 px-3 py-2">
                <span data-help="est-finder" className="block">
                  <EstimateFinder />
                </span>
              </div>
            </div>
          ) : null}
          <DemoDays />
          <ShowcaseBanner />
          {mint ? null : <BannerBar />}
        </header>
        <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", mint && showDesktop && "hidden")}>
          <PageSplitRow api={split} fill={fill} modules={mods} pathname={pathname} searchStr={searchStr}>
            {page}
          </PageSplitRow>
        </div>
        <div
          id="mint-desktop-host"
          className={cn("min-h-0 min-w-0 flex-1 flex-col", mint && showDesktop ? "flex" : "hidden")}
        />
      </div>
      <AppGrid
        open={gridOpen}
        onClose={() => setGridOpen(false)}
        modules={mods}
        pins={pinState.pins}
        onTogglePin={pinState.toggle}
        pagesByModule={pagesByModule}
        pathname={pathname}
        searchStr={searchStr}
        pinStatus={pinState.status}
        onRetryPin={pinState.retry}
        onOpenPage={onOpenPage}
      />
      <NavDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} {...navProps} />
      {mint ? (
        <MintDesk
          modules={mods}
          pins={pinState.pins}
          activeId={activeId}
          pagesByModule={pagesByModule}
          modulesReady={modulesReady}
          onOpenPage={onOpenPage}
          windowsShown={windowsShown}
          allowPage={(page) => {
            const cut = page.path.indexOf("?");
            const to = cut < 0 ? page.path : page.path.slice(0, cut);
            const search = cut < 0 ? undefined : Object.fromEntries(new URLSearchParams(page.path.slice(cut + 1)));
            return pageAllowed({ id: page.id, label: page.id, to, search, screenNo: page.screenNo });
          }}
          pathname={pathname}
          searchStr={searchStr}
          fullName={fullName}
          office={deskQ.data?.office ?? ""}
          zone={deskQ.data?.zone ?? ""}
          favorites={deskQ.data?.favorites ?? []}
          workspaces={deskQ.data?.workspaces ?? []}
          activeWorkspace={deskQ.data?.active ?? "1"}
          launchers={deskQ.data?.launchers ?? []}
          panes={split.panes.map((pane) => ({ path: pane.path }))}
          focusedIndex={split.focusedIndex}
          showDesktop={showDesktop}
          pendingApprovals={pendingApprovals}
          onShowDesktop={setShowDesktop}
          onFocusMain={split.focusMain}
          onFocusPane={split.focusPane}
          onClosePane={split.closePane}
          onMove={split.moveWindow}
        />
      ) : null}
      <ChatBus />
      <ChatLive />
      <CommandBar />
      <ConfettiLayer />
      <GamepadHost />
    </div>
  );
}

/**
 * Phone home for a page Save. Fixed to the bottom, above the safe area,
 * and under dialogs (z-50). Wide screens hide it; Save stays in the header there.
 * The measured height is --phone-save-bar so the page can scroll clear of it.
 */
function PhoneSaveHost() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const publish = () => {
      const hidden = getComputedStyle(el).display === "none";
      const box = hidden ? 0 : el.getBoundingClientRect().height;
      const height = Number.isFinite(box) && box > 0 ? box : 0;
      root.style.setProperty("--phone-save-bar", `${height}px`);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    const query = window.matchMedia("(min-width: 768px)");
    query.addEventListener("change", publish);
    return () => {
      observer.disconnect();
      query.removeEventListener("change", publish);
      root.style.removeProperty("--phone-save-bar");
    };
  }, []);
  return (
    <div
      ref={ref}
      id="estimate-save-phone"
      data-testid="phone-save-bar"
      className="phone-save-bar no-print fixed inset-x-0 bottom-0 z-40 flex flex-col empty:hidden md:hidden"
    />
  );
}

/**
 * The current screen's number (from SCREENS by path) in the page's bottom-right
 * corner, for bug reports. Selectable; a click copies "S-120 /jobs". Not printed.
 */
function ScreenTag({ no, pathname }: { no: number; pathname: string }) {
  const [copied, setCopied] = useState(false);
  const text = `S-${no} ${pathname}`;
  return (
    <button
      type="button"
      data-testid="screen-tag"
      title="Screen number, for bug reports. Click to copy."
      className="inline-flex select-text items-center justify-center gap-1 px-1 font-mono text-[10px] leading-none text-subtle/70 hover:text-muted max-sm:min-h-10 max-sm:min-w-6"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          },
          () => undefined,
        );
      }}
    >
      S-{no}
      {copied ? <span className="text-muted">copied</span> : null}
    </button>
  );
}
