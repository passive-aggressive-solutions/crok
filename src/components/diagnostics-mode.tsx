import { createContext, useContext, type ReactNode } from "react";
import type { DiagnosticsMode } from "@/lib/install-ops";

/** "open" is outside Diagnostics, where the same control keeps its own gate. */
const DiagnosticsModeContext = createContext<DiagnosticsMode | "open">("open");

export function DiagnosticsModeProvider({ mode, children }: { mode: DiagnosticsMode; children: ReactNode }) {
  return <DiagnosticsModeContext.Provider value={mode}>{children}</DiagnosticsModeContext.Provider>;
}

/**
 * True when this seat may change Diagnostics.
 * Outside the Diagnostics page the value is "open": the control keeps its own server check.
 */
export function useDiagnosticsWrite(): boolean {
  const mode = useContext(DiagnosticsModeContext);
  if (mode === "open") return true;
  return mode === "write";
}
