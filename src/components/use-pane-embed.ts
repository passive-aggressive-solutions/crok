import { useLayoutEffect, useState } from "react";
import { isEmbedSearch } from "@/lib/page-split-core";
import type { PaneBox } from "@/lib/pane-embed-core";

export type SplitPlacement = {
  embedded: boolean;
  splitOn: boolean;
  mainIsFrame: boolean;
  box: PaneBox | null;
};

const EMPTY: SplitPlacement = { embedded: false, splitOn: false, mainIsFrame: false, box: null };

/** This document is a split pane, or the top page has a split open. */
export function documentInSplit(): boolean {
  const place = readSplitPlacement();
  return place.embedded || place.splitOn;
}

/**
 * Read the pane box from the main column, not from the window.
 * The adopted frame is marked on the column so the top page does not
 * start a second spreadsheet or desktop over it.
 */
export function readSplitPlacement(): SplitPlacement {
  if (typeof document === "undefined") return EMPTY;
  let embedded = isEmbedSearch(window.location.search);
  if (!embedded) {
    try {
      const frame = window.frameElement;
      embedded = frame instanceof HTMLElement && frame.dataset.pageSplit === "1";
    } catch {
      embedded = true;
    }
  }
  const splitOn = document.documentElement.classList.contains("crok-page-split");
  const body = document.querySelector("[data-split-main-body]");
  // The column attribute, not a parked frame's role. A closed slot can leave the role behind.
  const mainIsFrame = body?.getAttribute("data-split-main-frame") === "1";
  const rect = body?.getBoundingClientRect();
  const box =
    rect && rect.width >= 2 && rect.height >= 2
      ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
      : null;
  return { embedded, splitOn, mainIsFrame, box };
}

function samePlacement(left: SplitPlacement, right: SplitPlacement): boolean {
  if (left.embedded !== right.embedded || left.splitOn !== right.splitOn || left.mainIsFrame !== right.mainIsFrame) return false;
  if (!left.box || !right.box) return left.box === right.box;
  return (
    Math.round(left.box.left) === Math.round(right.box.left) &&
    Math.round(left.box.top) === Math.round(right.box.top) &&
    Math.round(left.box.width) === Math.round(right.box.width) &&
    Math.round(left.box.height) === Math.round(right.box.height)
  );
}

/** Follow the main pane. The observer watches that element, not the window. */
export function useSplitPlacement(): SplitPlacement {
  const [place, setPlace] = useState<SplitPlacement>(EMPTY);
  useLayoutEffect(() => {
    let ro: ResizeObserver | null = null;
    let watched: Element | null = null;
    const apply = () => {
      const next = readSplitPlacement();
      setPlace((prev) => (samePlacement(prev, next) ? prev : next));
      const body = document.querySelector("[data-split-main-body]");
      if (body === watched) return;
      ro?.disconnect();
      ro = null;
      watched = body;
      if (body && typeof ResizeObserver !== "undefined") {
        ro = new ResizeObserver(apply);
        ro.observe(body);
      }
    };
    apply();
    const mo = new MutationObserver(apply);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    mo.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-split-role", "data-split-main-frame"],
    });
    return () => {
      ro?.disconnect();
      mo.disconnect();
    };
  }, []);
  return place;
}
