// CROK: make AnythingLLM's server (3001) and collector (8888) listen on loopback only.
// Loaded with NODE_OPTIONS=--require; only listen() calls that give no host are changed.
"use strict";
const net = require("net");
const orig = net.Server.prototype.listen;
const LOOP = "127.0.0.1";
net.Server.prototype.listen = function (...args) {
  const a0 = args[0];
  if (typeof a0 === "number" || (typeof a0 === "string" && /^\d+$/.test(a0))) {
    if (args.length === 1 || typeof args[1] === "function") args.splice(1, 0, LOOP);
  } else if (a0 && typeof a0 === "object" && a0.port !== undefined && !a0.host && !a0.path && !a0.fd && !a0.handle) {
    args[0] = { ...a0, host: LOOP };
  }
  return orig.apply(this, args);
};
