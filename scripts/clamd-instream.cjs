/**
 * CommonJS door for the office signer. The scan itself is the authenticated
 * gateway, or a unix socket on this machine. This file does not open a TCP port.
 */
module.exports = {
  scanFile(filePath, env, deadlineMs) {
    return import("./scan-gateway.mjs").then((mod) => mod.scanGatewayFile(filePath, env, deadlineMs));
  },
  scanBuffer(bytes, env, deadlineMs, filename) {
    return import("./scan-gateway.mjs").then((mod) =>
      mod.scanGatewayBytes(bytes, filename || "upload", env, deadlineMs > 0 ? deadlineMs : undefined),
    );
  },
  probe(env, timeoutMs) {
    return import("./scan-gateway.mjs").then((mod) => mod.probeScanner(env, timeoutMs));
  },
};
