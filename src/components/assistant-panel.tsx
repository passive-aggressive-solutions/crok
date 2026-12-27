import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import {
  assistantCue,
  getHelperAnimate,
  hintOtherCatalogs,
  listAssistantModes,
  moduleFromPath,
  resolveNext,
  setAssistantMode,
  setAssistantModeEverywhere,
  setHelperAnimate,
  type AssistModule,
  type AssistPageState,
  type CatalogHint,
} from "@/lib/assistant";
import { GLOBAL_HELP_MODULE, helpModuleFor, resolveHelpMode, type HelpMode } from "@/lib/help/help-mode";
import { helperAnimateCacheKey, parseAnimateCache, type NudgeMood } from "@/lib/kettle-life";

type AssistValue = {
  /** screens.ts module whose help level applies here (me, estimate, job, time…). */
  helpModule: string;
  /** Old path-derived key used only for context nudges (material, manufacture…). */
  moduleId: AssistModule;
  mode: HelpMode;
  setMode: (m: HelpMode) => void;
  setModeEverywhere: (m: HelpMode) => void;
  /** Context nudge for the live page state; "" when there is nothing to say. */
  message: string;
  /** Face for that nudge. Null keeps the kettle's own face. */
  nudgeMood: NudgeMood;
  /** Animate helper. Eyes, blinks, and the idle wobble. */
  animate: boolean;
  setAnimate: (on: boolean) => void;
  animatePending: boolean;
  animateError: boolean;
  animateSuccess: boolean;
  nextTarget: ReturnType<typeof resolveNext>;
  hints: CatalogHint[];
  setPage: (page: AssistPageState) => void;
  setExtras: (e: { hasEstimate: boolean; printNudge: boolean }) => void;
};

const AssistCtx = createContext<AssistValue | null>(null);

export const ASSIST_MODES_KEY = ["assistant-modes"] as const;
export const ASSIST_ANIMATE_KEY = ["assistant-animate"] as const;

function cachedAnimate(userId: string | null | undefined): boolean | null {
  if (!userId || typeof localStorage === "undefined") return null;
  try {
    return parseAnimateCache(localStorage.getItem(helperAnimateCacheKey(userId)));
  } catch {
    return null;
  }
}

function writeAnimateCache(userId: string, animate: boolean) {
  try {
    localStorage.setItem(helperAnimateCacheKey(userId), animate ? "1" : "0");
  } catch {
    /* private mode */
  }
}

export function AssistantProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const { user } = useCurrentUserState();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const moduleId = moduleFromPath(pathname);
  const helpModule = helpModuleFor(pathname, searchStr);
  const [page, setPage] = useState<AssistPageState>({});
  const [extras, setExtras] = useState({ hasEstimate: false, printNudge: false });
  const catalogs = page.catalogs ?? [];
  const q = (page.query ?? "").trim();
  const modesQ = useQuery({
    queryKey: ASSIST_MODES_KEY,
    queryFn: () => listAssistantModes(),
    enabled: Boolean(user),
    staleTime: 60_000,
  });
  const mode = resolveHelpMode(modesQ.data ?? {}, helpModule);
  const animateQ = useQuery({
    queryKey: ASSIST_ANIMATE_KEY,
    queryFn: () => getHelperAnimate(),
    enabled: Boolean(user),
    staleTime: 60_000,
  });
  const [cached, setCached] = useState<boolean | null>(null);
  useEffect(() => {
    setCached(cachedAnimate(user?.id));
  }, [user?.id]);
  const animate = animateQ.data ?? cached ?? true;
  const hintsQ = useQuery({
    queryKey: ["assistant-hint", moduleId, q, catalogs.join("|")],
    queryFn: () => hintOtherCatalogs({ data: { q, catalogs } }),
    enabled:
      Boolean(user) &&
      (moduleId === "material" || moduleId === "manufacture") &&
      catalogs.length > 0 &&
      !catalogs.includes("__all__") &&
      q.length >= 2 &&
      mode !== "off",
  });
  const hints: CatalogHint[] = hintsQ.data ?? [];
  const setModeMut = useMutation({
    mutationFn: (next: HelpMode) => setAssistantMode({ data: { moduleId: helpModule, mode: next } }),
    onMutate: (next) => {
      qc.setQueryData<Record<string, HelpMode>>(ASSIST_MODES_KEY, (cur) => ({ ...(cur ?? {}), [helpModule]: next }));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ASSIST_MODES_KEY }),
  });
  const everywhereMut = useMutation({
    mutationFn: (next: HelpMode) => setAssistantModeEverywhere({ data: { mode: next } }),
    onMutate: (next) => {
      qc.setQueryData<Record<string, HelpMode>>(ASSIST_MODES_KEY, { [GLOBAL_HELP_MODULE]: next });
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ASSIST_MODES_KEY }),
  });
  const animateMut = useMutation({
    mutationFn: (next: boolean) => setHelperAnimate({ data: { animate: next } }),
    onMutate: (next) => {
      qc.setQueryData(ASSIST_ANIMATE_KEY, next);
    },
    onSuccess: (next) => {
      if (user) writeAnimateCache(user.id, next);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ASSIST_ANIMATE_KEY }),
  });

  const nextTarget = resolveNext({
    module: moduleId,
    page,
    hints,
    hasEstimate: extras.hasEstimate,
    printNudge: extras.printNudge,
  });
  const cue = assistantCue({
    mode,
    module: moduleId,
    page: { ...page, next: nextTarget },
    hints,
    hasEstimate: extras.hasEstimate,
    printNudge: extras.printNudge,
  });
  const message = cue.text;
  const nudgeMood = cue.mood;

  const value = useMemo<AssistValue>(
    () => ({
      helpModule,
      moduleId,
      mode,
      setMode: (m) => setModeMut.mutate(m),
      setModeEverywhere: (m) => everywhereMut.mutate(m),
      message,
      nudgeMood,
      animate,
      setAnimate: (on) => animateMut.mutate(on),
      animatePending: animateMut.isPending,
      animateError: animateMut.isError,
      animateSuccess: animateMut.isSuccess,
      nextTarget,
      hints,
      setPage,
      setExtras,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [helpModule, moduleId, mode, message, nudgeMood, animate, animateMut.isPending, animateMut.isError, animateMut.isSuccess, nextTarget, hints],
  );

  return <AssistCtx.Provider value={value}>{children}</AssistCtx.Provider>;
}

export function useAssistant(): AssistValue {
  const ctx = useContext(AssistCtx);
  if (!ctx) {
    return {
      helpModule: "home",
      moduleId: "estimate",
      mode: "off",
      setMode: () => undefined,
      setModeEverywhere: () => undefined,
      message: "",
      nudgeMood: null,
      animate: true,
      setAnimate: () => undefined,
      animatePending: false,
      animateError: false,
      animateSuccess: false,
      nextTarget: null,
      hints: [],
      setPage: () => undefined,
      setExtras: () => undefined,
    };
  }
  return ctx;
}

export function useAssistantPage(page: AssistPageState) {
  const { setPage } = useAssistant();
  const key = JSON.stringify(page);
  useEffect(() => {
    setPage(page);
    return () => setPage({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, setPage]);
}

export function useAssistExtras(extras: { hasEstimate: boolean; printNudge: boolean }) {
  const { setExtras } = useAssistant();
  useEffect(() => {
    setExtras(extras);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extras.hasEstimate, extras.printNudge, setExtras]);
}
