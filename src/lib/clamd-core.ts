/**
 * Local clamd (installer phase 5, Recruit module): INSTREAM framing and reply parsing.
 * Pure, no I/O, no aliases, so `node --test` can import it directly.
 *
 * Protocol: send "zINSTREAM\0", then chunks of <4-byte big-endian length><bytes>, then a
 * zero-length chunk. clamd answers "stream: OK\0", "stream: <name> FOUND\0" or "... ERROR\0".
 */
export type ClamdResult = "clean" | "infected" | "error";

export const CLAMD_CHUNK = 64 * 1024;

/** Only absolute unix socket paths; no relative paths, no NUL or newlines. */
export function clamdSocketAllowed(path: string | undefined): boolean {
  return Boolean(path && path.startsWith("/") && path.length < 108 && !/[\0\n\r]/.test(path));
}

/** The full INSTREAM request for `bytes`, as a list of buffers to write in order. */
export function instreamFrames(bytes: Uint8Array, chunk = CLAMD_CHUNK): Buffer[] {
  const out: Buffer[] = [Buffer.from("zINSTREAM\0")];
  for (let i = 0; i < bytes.length; i += chunk) {
    const part = bytes.subarray(i, Math.min(i + chunk, bytes.length));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(part.length, 0);
    out.push(len, Buffer.from(part));
  }
  out.push(Buffer.alloc(4));
  return out;
}

export function parseClamdReply(reply: string): ClamdResult {
  const t = reply.replace(/\0+$/, "").trim();
  if (/^stream: OK$/.test(t)) return "clean";
  if (/^stream: .+ FOUND$/.test(t)) return "infected";
  return "error";
}
