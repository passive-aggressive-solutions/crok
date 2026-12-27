/**
 * Live deps for the remote gate. The stored Developer flag is read from
 * user_flags. A developer email list is not consulted.
 */
import { developerFlagOn } from "./user-flags-core.ts";
import { handleRemoteGate as runGate, writeGateAudit, type GateInput, type GateSession } from "./remote-gate.ts";

async function readSession(headers: Headers): Promise<GateSession | null> {
  const { auth } = await import("./auth/server.ts");
  const { sessionsConfigured } = await import("./auth/verify.server.ts");
  if (!sessionsConfigured()) return null;
  const session = await auth.api.getSession({ headers });
  const userId = session?.user?.id;
  const sessionId = session?.session?.id;
  if (!userId || !sessionId) return null;
  const { getSql } = await import("./db.ts");
  const { sessionRowLive } = await import("./auth/session-live.ts");
  const sql = await getSql();
  const rows = await sql.query<{ id: string; expiresAt: string | Date | null }>(
    `select id, "expiresAt" from "session" where id = $1 and "userId" = $2`,
    [sessionId, userId],
  );
  if (!sessionRowLive(rows[0])) return null;
  const email = typeof session.user.email === "string" ? session.user.email : "";
  return { userId, email };
}

async function developerFlag(userId: string): Promise<boolean> {
  const { getSql } = await import("./db.ts");
  const sql = await getSql();
  return developerFlagOn((text, params) => sql.query(text, params ?? []), userId);
}

async function audit(row: Parameters<typeof writeGateAudit>[1]) {
  const { getSql } = await import("./db.ts");
  const sql = await getSql();
  return writeGateAudit((text, params) => sql.query(text, params ?? []), row);
}

export async function handleRemoteGate(input: GateInput): Promise<Response | null> {
  return runGate(input, {
    env: process.env,
    readSession,
    developerFlag,
    audit,
    log: (line) => console.info(line),
    warn: (line) => console.warn(line),
  });
}
