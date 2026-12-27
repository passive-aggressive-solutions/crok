import { useSyncExternalStore } from "react";
import { linkCubbyGlass, type LinkCubbyGlass } from "@/lib/link-cubby-core";

/**
 * Software or unknown renderer. When the GPU name is hidden (LibreWolf
 * anti-fingerprinting) or WebGL is blocked, treat it as weak and use lite.
 */
function softwareRenderer(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl");
    if (!gl) return true;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    if (!ext) return true;
    const renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return !renderer || /swiftshader|llvmpipe|softpipe|microsoft basic render/i.test(renderer);
  } catch {
    return true;
  }
}

/** One WebGL probe per page load. It used to run on every render. */
let softwareCached: boolean | null = null;
function softwareOnce(): boolean {
  if (softwareCached === null) softwareCached = softwareRenderer();
  return softwareCached;
}

export function detectLinkCubbyGlass(): LinkCubbyGlass {
  if (typeof window === "undefined" || typeof CSS === "undefined") return "off";
  const preserve3d = CSS.supports("transform-style", "preserve-3d");
  const backdrop = CSS.supports("backdrop-filter", "blur(8px)") || CSS.supports("-webkit-backdrop-filter", "blur(8px)");
  const hasSelector = CSS.supports("selector(:has(*))");
  const reducedTransparency = window.matchMedia("(prefers-reduced-transparency: reduce)").matches;
  return linkCubbyGlass({
    preserve3d,
    backdrop,
    hasSelector,
    reducedTransparency,
    software: softwareOnce(),
  });
}

function subscribe(onChange: () => void) {
  if (typeof window === "undefined") return () => {};
  const media = window.matchMedia("(prefers-reduced-transparency: reduce)");
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function useLinkCubbyGlass(): LinkCubbyGlass {
  return useSyncExternalStore(subscribe, detectLinkCubbyGlass, () => "off");
}
