import { useEffect, useRef } from "react";
import { GAMEPAD_EVENT, type GamepadEventDetail } from "@/lib/gamepad/event";
import { bumpedQty, duplicateLineData } from "@/lib/gamepad/estimate";
import { addLine, updateLine } from "@/lib/jobs";
import type { Job, LineItem } from "@/lib/types";

/**
 * Saved estimate line. Triggers change quantity. A long A copies the row.
 * The host already refused a destructive click before this event.
 */
export function useGamepadLine(input: {
  refName: string;
  row: LineItem;
  editing: boolean;
  locked: boolean;
  readOnly: boolean;
  onNudge: (delta: 1 | -1) => void;
  onSaved: (job: Job) => void;
  onError: (message: string) => void;
}) {
  const rowRef = useRef(input.row);
  const editingRef = useRef(input.editing);
  const savedRef = useRef(input.onSaved);
  const errorRef = useRef(input.onError);
  const nudgeRef = useRef(input.onNudge);
  rowRef.current = input.row;
  editingRef.current = input.editing;
  savedRef.current = input.onSaved;
  errorRef.current = input.onError;
  nudgeRef.current = input.onNudge;
  const requested = useRef(input.row.qty);
  const pending = useRef<number | null>(null);
  const flushing = useRef(false);
  const copying = useRef(false);

  useEffect(() => {
    if (!flushing.current && pending.current == null) requested.current = input.row.qty;
  }, [input.row.qty]);

  useEffect(() => {
    const refName = input.refName;
    const locked = input.locked;
    const readOnly = input.readOnly;

    async function runQty() {
      try {
        while (pending.current != null) {
          const target = pending.current;
          pending.current = null;
          const line = rowRef.current;
          const next = await updateLine({ data: { ref: refName, id: line.id, qty: target } });
          savedRef.current(next);
        }
      } catch (err) {
        pending.current = null;
        requested.current = rowRef.current.qty;
        errorRef.current(err instanceof Error ? err.message : "Could not change the quantity");
      } finally {
        flushing.current = false;
        if (pending.current != null) {
          flushing.current = true;
          void runQty();
        }
      }
    }

    function queueQty(delta: 1 | -1) {
      requested.current = bumpedQty(requested.current, delta);
      pending.current = requested.current;
      if (flushing.current) return;
      flushing.current = true;
      void runQty();
    }

    async function copyRow() {
      if (copying.current) return;
      const line = rowRef.current;
      if (!line.description.trim()) return;
      copying.current = true;
      try {
        const next = await addLine({ data: duplicateLineData(refName, line) });
        savedRef.current(next);
      } catch (err) {
        errorRef.current(err instanceof Error ? err.message : "Could not copy the line");
      } finally {
        copying.current = false;
      }
    }

    function onPad(event: Event) {
      const detail = (event as CustomEvent<GamepadEventDetail>).detail;
      if (!detail || detail.blocked) return;
      if (detail.lineId !== String(rowRef.current.id)) return;
      if (locked || readOnly) return;
      if (detail.action === "qtyUp" || detail.action === "qtyDown") {
        const delta = detail.action === "qtyUp" ? 1 : -1;
        if (editingRef.current) {
          nudgeRef.current(delta);
          return;
        }
        queueQty(delta);
        return;
      }
      if (detail.action === "duplicate") void copyRow();
    }

    window.addEventListener(GAMEPAD_EVENT, onPad);
    return () => window.removeEventListener(GAMEPAD_EVENT, onPad);
  }, [input.refName, input.locked, input.readOnly]);
}
