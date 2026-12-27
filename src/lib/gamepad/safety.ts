/**
 * The pad may focus a destructive control. It must not activate it.
 * Delete, import, restore, purge, and clone stay on the keyboard or the
 * passkey step-up that already guards them. Typing YES stays on the keyboard.
 */

export type ControlFact = {
  name: string;
  testId: string;
  /** "step-up", "yes", or "destructive" when a parent marks the control. */
  guard: string;
};

export type GamepadEffect =
  | { type: "move"; dir: "up" | "down" | "left" | "right" }
  | { type: "click" }
  | { type: "block" }
  | { type: "duplicate" }
  | { type: "qty"; delta: 1 | -1; target: "line" | "draft" }
  | { type: "add-line" }
  | { type: "part-search" }
  | { type: "back" }
  | { type: "tab"; dir: -1 | 1 }
  | { type: "none" };

const MOVE: Record<string, "up" | "down" | "left" | "right"> = {
  focusUp: "up",
  focusDown: "down",
  focusLeft: "left",
  focusRight: "right",
};

export function isDestructiveControl(fact: ControlFact): boolean {
  if (fact.guard === "step-up" || fact.guard === "yes" || fact.guard === "destructive") return true;
  const name = fact.name.replace(/\s+/g, " ").trim();
  const id = fact.testId;
  if (/type yes/i.test(name)) return true;
  if (/^restore graphite\b/i.test(name)) return false;
  if (/^(delete|import|restore|purge|clone)\b/i.test(name)) return true;
  if (/\b(delete|purge)\b/i.test(name)) return true;
  if (/\b(import|restore|clone)\b/i.test(name) && !/graphite/i.test(name)) return true;
  if (/(^|[-_])(delete|purge|import|restore|clone)($|[-_])/i.test(id) && !/graphite/i.test(id)) return true;
  return false;
}

export function effectFor(input: {
  action: string;
  long: boolean;
  destructive: boolean;
  onLine: boolean;
  onDraftQty: boolean;
}): GamepadEffect {
  const dir = MOVE[input.action];
  if (dir) return { type: "move", dir };
  if (input.action === "activate" && input.long && input.onLine) return { type: "duplicate" };
  if (input.action === "activate") return input.destructive ? { type: "block" } : { type: "click" };
  if (input.action === "back") return { type: "back" };
  if (input.action === "tabPrev") return { type: "tab", dir: -1 };
  if (input.action === "tabNext") return { type: "tab", dir: 1 };
  if (input.action === "qtyUp" || input.action === "qtyDown") {
    const delta = input.action === "qtyUp" ? 1 : -1;
    if (input.onDraftQty) return { type: "qty", delta, target: "draft" };
    if (input.onLine) return { type: "qty", delta, target: "line" };
    return { type: "none" };
  }
  if (input.action === "addLine") return { type: "add-line" };
  if (input.action === "partSearch") return { type: "part-search" };
  return { type: "none" };
}

/** B closes with Cancel or Close. It never presses the confirm control. */
export function chooseBack(options: readonly { id: string; name: string }[]): { kind: "click"; id: string } | { kind: "escape" } {
  const cancel = options.find((option) => {
    const name = option.name.replace(/\s+/g, " ").trim();
    if (!/^(cancel|close|back)$/i.test(name)) return false;
    return !isDestructiveControl({ name, testId: "", guard: "" });
  });
  if (cancel) return { kind: "click", id: cancel.id };
  return { kind: "escape" };
}
