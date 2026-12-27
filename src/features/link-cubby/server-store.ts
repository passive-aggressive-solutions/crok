import { checkLinkCubbyItem, loadLinkCubby, saveLinkCubby, type LinkCubbyRow } from "@/lib/link-cubby";
import type { LinkCubbyData } from "./types";
import type { LinkCubbyStore } from "./store";

export type ServerLinkCubbyStore = LinkCubbyStore & {
  revision(): number;
  setRevision(n: number): void;
};

export function createServerLinkCubbyStore(seed: LinkCubbyRow): ServerLinkCubbyStore {
  let revision = seed.revision;
  const initial: LinkCubbyData | null =
    seed.found && seed.drawers.length > 0
      ? {
          version: 1,
          drawers: seed.drawers,
          updatedAt: seed.updatedAt ? Date.parse(seed.updatedAt) || Date.now() : Date.now(),
        }
      : null;
  return {
    revision: () => revision,
    setRevision(n) {
      revision = n;
    },
    load() {
      return initial;
    },
    async refresh() {
      const fresh = await loadLinkCubby();
      if (fresh.revision > revision) revision = fresh.revision;
      return { version: 1, drawers: fresh.drawers, updatedAt: Date.now() };
    },
    async check(item) {
      return checkLinkCubbyItem({ data: { itemId: item.id } });
    },
    async save(data) {
      const result = await saveLinkCubby({ data: { revision, drawers: data.drawers } });
      if (!result.ok) throw new Error(result.error);
      revision = result.revision;
    },
  };
}
