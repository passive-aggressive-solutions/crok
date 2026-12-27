import { useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";

/** Temporary attach: JobSplit never got wrapped in field.tsx. Do not leave this in after field.tsx owns the split. */
export function FieldDeskFix() {
  const search = useRouterState({ select: (s) => s.location.href });

  useEffect(() => {
    const sticky = document.querySelector("main .sticky");
    if (sticky) {
      sticky.querySelectorAll("button").forEach((btn) => {
        if (btn.textContent?.trim() === "Folders") {
          btn.classList.add("hidden");
        }
      });
      const tabs = Array.from(sticky.querySelectorAll("button"));
      const all = tabs.find((b) => b.textContent?.trim() === "All Jobs");
      const mine = tabs.find((b) => b.textContent?.trim() === "My jobs");
      if (search.includes("tab=jobs") && all) all.click();
      if ((!search.includes("tab=") || search.includes("tab=mine")) && mine && search.includes("from-strip")) {
        mine.click();
      }
    }

    const grid = document.querySelector("main .mt-4.grid");
    if (!grid || grid.getAttribute("data-split") === "1") return;
    grid.setAttribute("data-split", "1");
    grid.classList.add("min-h-0", "lg:h-[calc(100dvh-var(--app-header,9rem)-12rem)]");
    const left = grid.firstElementChild as HTMLElement | null;
    const right = grid.lastElementChild as HTMLElement | null;
    if (left) {
      left.classList.remove("overflow-hidden");
      left.classList.add("max-h-[42vh]", "overflow-y-auto", "overscroll-contain", "lg:max-h-none");
    }
    if (right) {
      right.classList.add("min-h-0", "overflow-y-auto", "overscroll-contain");
    }
  });

  return null;
}
