import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

function samePlace(aRaw: string, bRaw: string): boolean {
  const a = new URL(aRaw, "https://crok.us.com");
  const b = new URL(bRaw, "https://crok.us.com");
  if (a.pathname !== b.pathname || a.hash !== b.hash) return false;
  if ([...a.searchParams.keys()].length !== [...b.searchParams.keys()].length) return false;
  for (const [key, value] of a.searchParams) {
    if (b.searchParams.get(key) !== value) return false;
  }
  return true;
}

/** Client redirect to a same-origin path, query string included. */
export function ReplaceHref({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => {
    if (!samePlace(router.state.location.href, href)) router.history.replace(href);
  }, [href, router]);
  return <p className="px-6 py-8 text-sm text-muted">Opening…</p>;
}
