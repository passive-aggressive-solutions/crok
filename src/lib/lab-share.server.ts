/** Database side of the Northline v2 share links. Server-only. Install-wide tables (row security: install scope). */
import { withInstallScope } from "./shop-scope.ts";
import type { ShareStore } from "./lab-share-core.ts";

function when(value: unknown): Date | null {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d : null;
}

export function dbShareStore(): ShareStore {
  return {
    async find(tokenHash) {
      const rows = await withInstallScope((sql) =>
        sql.query<{ id: string | number; expires_at: unknown; revoked_at: unknown }>(
          `select id, expires_at, revoked_at from lab_share_links where token_hash = $1 and variant = 'concept'`,
          [tokenHash],
        ),
      );
      const row = rows[0];
      return row ? { id: String(row.id), expiresAt: when(row.expires_at), revokedAt: when(row.revoked_at) } : null;
    },
    async visit(v) {
      await withInstallScope((sql) =>
        sql.query(
          `insert into lab_share_visits (link_id, at, outcome, path, ip, user_agent) values ($1, $2, $3, $4, $5, $6)`,
          [v.linkId, v.at.toISOString(), v.outcome, v.path, v.ip, v.userAgent],
        ),
      );
    },
    async create(row) {
      const rows = await withInstallScope((sql) =>
        sql.query<{ id: string | number; created_at: unknown }>(
          `insert into lab_share_links (token_hash, label, created_by, expires_at) values ($1, $2, $3, $4) returning id, created_at`,
          [row.tokenHash, row.label, row.createdBy, row.expiresAt.toISOString()],
        ),
      );
      return { id: String(rows[0]!.id), createdAt: when(rows[0]!.created_at) ?? new Date() };
    },
    async list() {
      const rows = await withInstallScope((sql) =>
        sql.query<{
          id: string | number;
          label: string;
          created_at: unknown;
          expires_at: unknown;
          revoked_at: unknown;
          last_visit: unknown;
          visits: string | number;
        }>(
          `select l.id, l.label, l.created_at, l.expires_at, l.revoked_at,
                  (select max(v.at) from lab_share_visits v where v.link_id = l.id and v.outcome = 'ok') as last_visit,
                  (select count(*) from lab_share_visits v where v.link_id = l.id and v.outcome = 'ok') as visits
             from lab_share_links l order by l.created_at desc limit 200`,
        ),
      );
      return rows.map((r) => ({
        id: String(r.id),
        label: r.label,
        createdAt: when(r.created_at) ?? new Date(0),
        expiresAt: when(r.expires_at) ?? new Date(0),
        revokedAt: when(r.revoked_at),
        lastVisitAt: when(r.last_visit),
        visits: Number(r.visits) || 0,
      }));
    },
    async revoke(id, at) {
      const rows = await withInstallScope((sql) =>
        sql.query<{ id: string | number }>(
          `update lab_share_links set revoked_at = coalesce(revoked_at, $2) where id = $1 returning id`,
          [id, at.toISOString()],
        ),
      );
      return rows.length > 0;
    },
  };
}
