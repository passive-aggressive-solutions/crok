import { useNavigate, useRouterState } from "@tanstack/react-router";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";

const EstimateQuery = createContext<{ q: string; setQ: (q: string) => void } | null>(null);

export function EstimateQueryProvider({ children }: { children: ReactNode }) {
  const [q, setQ] = useState("");
  return <EstimateQuery.Provider value={{ q, setQ }}>{children}</EstimateQuery.Provider>;
}

export function useEstimateQuery() {
  const ctx = useContext(EstimateQuery);
  if (!ctx) return { q: "", setQ: () => undefined };
  return ctx;
}

export function EstimateFinder() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { q, setQ } = useEstimateQuery();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "/") return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      e.preventDefault();
      inputRef.current?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <Input
      ref={inputRef}
      value={q}
      onChange={(e) => {
        setQ(e.target.value);
        if (pathname !== "/estimates") void navigate({ to: "/estimates" });
      }}
      placeholder="Find #, name, client  ·  / to focus"
      aria-label="Find estimate"
      id="estimate-finder"
      autoComplete="off"
    />
  );
}
