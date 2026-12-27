import { connect } from "node:net";

/** TCP check of the RDP port. The address comes from the server environment, not from the browser. */
export function probeRdp(host: string, port: number): Promise<{ ok: boolean; code?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean, code?: string) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve({ ok, code });
    };
    const socket = connect({ host, port });
    socket.setTimeout(800);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false, "ETIMEDOUT"));
    socket.once("error", (err: NodeJS.ErrnoException) => finish(false, err.code || "ECONNRESET"));
  });
}
