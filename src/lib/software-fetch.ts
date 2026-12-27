/**
 * Official download hosts for the starter catalog.
 * The list is code. An admin cannot edit it. Anything else is refused.
 * GitHub release asset hosts are allowed only as a redirect from that project's own release.
 */

export const FETCH_REFUSED = "That address is not an official download host. Nothing was fetched.";

export const CHECKSUM_UNAVAILABLE = "publisher checksum not available";

export const CHECKSUM_MATCHED = "Publisher checksum matched.";

export const CHECKSUM_MISMATCH = "The file does not match the publisher checksum. Nothing was stored.";

const GITHUB_ASSET_HOSTS = new Set([
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);

type FetchSpec = {
  hosts: readonly string[];
  redirectDomains?: readonly string[];
  github?: string;
  paths?: readonly { host: string; prefix: string }[];
};

export const SOFTWARE_FETCH: Readonly<Record<string, FetchSpec>> = {
  flameshot: { hosts: ["github.com", "flameshot.org"], github: "flameshot-org/flameshot" },
  "7zip": { hosts: ["www.7-zip.org", "7-zip.org"], redirectDomains: ["7-zip.org"] },
  p7zip: { hosts: ["github.com"], github: "p7zip-project/p7zip" },
  peazip: { hosts: ["github.com", "peazip.github.io"], github: "peazip/PeaZip" },
  notepadpp: {
    hosts: ["github.com", "notepad-plus-plus.org", "www.notepad-plus-plus.org"],
    github: "notepad-plus-plus/notepad-plus-plus",
    redirectDomains: ["notepad-plus-plus.org"],
  },
  keepassxc: {
    hosts: ["github.com", "keepassxc.org", "www.keepassxc.org"],
    github: "keepassxreboot/keepassxc",
    redirectDomains: ["keepassxc.org"],
  },
  putty: { hosts: ["www.chiark.greenend.org.uk", "chiark.greenend.org.uk", "the.earth.li"] },
  winscp: {
    hosts: ["winscp.net", "www.winscp.net", "github.com"],
    github: "winscp/winscp",
    redirectDomains: ["winscp.net"],
  },
  wireshark: {
    hosts: ["www.wireshark.org", "wireshark.org", "github.com"],
    github: "wireshark/wireshark",
    redirectDomains: ["wireshark.org"],
  },
  vlc: {
    hosts: ["get.videolan.org", "download.videolan.org", "www.videolan.org", "videolan.org"],
    redirectDomains: ["videolan.org"],
  },
  vscodium: { hosts: ["github.com"], github: "VSCodium/vscodium" },
  sumatrapdf: {
    hosts: ["www.sumatrapdfreader.org", "sumatrapdfreader.org", "github.com"],
    github: "sumatrapdfreader/sumatrapdf",
    redirectDomains: ["sumatrapdfreader.org"],
  },
  okular: {
    hosts: ["okular.kde.org", "apps.kde.org", "download.kde.org"],
    redirectDomains: ["kde.org"],
  },
  remmina: {
    hosts: ["remmina.org", "www.remmina.org", "github.com"],
    github: "FreeRDP/Remmina",
    redirectDomains: ["remmina.org"],
  },
  rufus: {
    hosts: ["rufus.ie", "www.rufus.ie", "github.com"],
    github: "pbatard/rufus",
    redirectDomains: ["rufus.ie"],
  },
  winmerge: {
    hosts: ["winmerge.org", "www.winmerge.org", "github.com"],
    github: "WinMerge/winmerge",
    redirectDomains: ["winmerge.org"],
  },
  meld: {
    hosts: ["meldmerge.org", "www.meldmerge.org", "download.gnome.org", "gitlab.gnome.org"],
    redirectDomains: ["meldmerge.org", "gnome.org"],
    paths: [{ host: "gitlab.gnome.org", prefix: "/gnome/meld/" }],
  },
};

export type PlannedDownload = {
  slug: string;
  url: URL;
  fromGithub: boolean;
  github: { owner: string; repo: string; tag: string; file: string } | null;
};

export function officialFetchHosts(slug: string): readonly string[] | null {
  return SOFTWARE_FETCH[slug]?.hosts ?? null;
}

function hostName(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, "");
}

function badHost(host: string): boolean {
  const name = hostName(host);
  if (!name || name === "localhost" || name.endsWith(".localhost")) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name)) return true;
  if (name.includes(":")) return true;
  return false;
}

function parseHttps(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(FETCH_REFUSED);
  }
  if (url.protocol !== "https:" || url.username || url.password) throw new Error(FETCH_REFUSED);
  if (url.port && url.port !== "443") throw new Error(FETCH_REFUSED);
  if (badHost(url.hostname)) throw new Error(FETCH_REFUSED);
  return url;
}

function domainOk(host: string, domain: string): boolean {
  const name = hostName(host);
  const root = hostName(domain);
  return name === root || name.endsWith(`.${root}`);
}

function githubRelease(pathname: string, repo: string): { owner: string; repo: string; tag: string; file: string } | null {
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length < 6) return null;
  if (parts[2]?.toLowerCase() !== "releases" || parts[3]?.toLowerCase() !== "download") return null;
  const owner = parts[0] ?? "";
  const name = parts[1] ?? "";
  if (`${owner}/${name}`.toLowerCase() !== repo.toLowerCase()) return null;
  const file = decodeURIComponent(parts[parts.length - 1] ?? "");
  const tag = parts.slice(4, -1).map(decodeURIComponent).join("/");
  if (!file || !tag) return null;
  return { owner, repo: name, tag, file };
}

function pathOk(spec: FetchSpec, url: URL): boolean {
  const host = hostName(url.hostname);
  for (const rule of spec.paths ?? []) {
    if (host !== hostName(rule.host)) continue;
    if (!url.pathname.toLowerCase().startsWith(rule.prefix.toLowerCase())) return false;
  }
  return true;
}

export function planOfficialDownload(slug: string, raw: string): PlannedDownload {
  const spec = SOFTWARE_FETCH[slug];
  if (!spec) throw new Error(FETCH_REFUSED);
  const url = parseHttps(raw);
  const host = hostName(url.hostname);
  if (!spec.hosts.some((item) => hostName(item) === host)) throw new Error(FETCH_REFUSED);
  if (!pathOk(spec, url)) throw new Error(FETCH_REFUSED);
  let github: PlannedDownload["github"] = null;
  if (host === "github.com") {
    if (!spec.github) throw new Error(FETCH_REFUSED);
    github = githubRelease(url.pathname, spec.github);
    if (!github) throw new Error(FETCH_REFUSED);
  }
  return { slug, url, fromGithub: github !== null, github };
}

/** A redirect is refused unless it stays on this item's official hosts. */
export function assertOfficialRedirect(slug: string, raw: string, fromGithub: boolean): void {
  const spec = SOFTWARE_FETCH[slug];
  if (!spec) throw new Error(FETCH_REFUSED);
  const url = parseHttps(raw);
  const host = hostName(url.hostname);
  const listed = spec.hosts.some((item) => hostName(item) === host);
  const domain = (spec.redirectDomains ?? []).some((item) => domainOk(host, item));
  const asset = fromGithub && GITHUB_ASSET_HOSTS.has(host);
  if (!listed && !domain && !asset) throw new Error(FETCH_REFUSED);
  if (host === "github.com") {
    if (!spec.github || !githubRelease(url.pathname, spec.github)) throw new Error(FETCH_REFUSED);
  }
  if (!pathOk(spec, url)) throw new Error(FETCH_REFUSED);
}

export function checksumStatus(published: string | null | undefined, sha256: string): "match" | "mismatch" | "unavailable" {
  if (published == null || published.trim() === "") return "unavailable";
  const hashes = published.toLowerCase().match(/\b[0-9a-f]{64}\b/g);
  if (!hashes?.length) return "unavailable";
  return hashes.includes(sha256.toLowerCase()) ? "match" : "mismatch";
}
