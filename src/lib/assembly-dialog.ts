/** Which assemblies sheet is open. Close drops it without writing. */
export type AssemblyDialog = "import" | "export" | null;

export type AssemblyDialogAction = "import" | "export" | "close";

/** Toggle a sheet, or dismiss whichever one is open. */
export function assemblyDialogAfter(open: AssemblyDialog, action: AssemblyDialogAction): AssemblyDialog {
  if (action === "close") return null;
  return open === action ? null : action;
}

/** Escape dismisses. Other keys leave the sheet alone. */
export function assemblyDialogFromKey(key: string): AssemblyDialogAction | null {
  return key === "Escape" ? "close" : null;
}
