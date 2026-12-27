function trimmedPath(pathname: string): string {
  const path = (pathname.split("?")[0] || "/").trim();
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

/**
 * The Find bar lives on the estimates list and the jobs list.
 * One open estimate does not show it.
 */
export function showsEstimateFinder(pathname: string): boolean {
  const trimmed = trimmedPath(pathname);
  return trimmed === "/estimates" || trimmed === "/jobs";
}

/** The estimates list draws Find beside the view buttons. The jobs list keeps it in the header. */
export function estimateFinderInHeader(pathname: string): boolean {
  return showsEstimateFinder(pathname) && trimmedPath(pathname) !== "/estimates";
}
