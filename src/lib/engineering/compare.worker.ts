/**
 * Vault Compare worker. Decodes, sanitizes, flattens, and diffs off the main thread,
 * so pan and zoom stay smooth while a large pair loads. Same-origin module script
 * (Vite emits it as a hashed /assets/ file), allowed by worker-src 'self'.
 * Fonts still come from the same Liberation Sans asset (#15) through dxf-flat.
 */
import { inlineCore } from "./compare-core-inline.ts";

type WorkerScope = {
  postMessage: (message: unknown, transfer: Transferable[]) => void;
  addEventListener: (type: "message", fn: (event: MessageEvent) => void) => void;
};

const core = inlineCore();
const scope = self as unknown as WorkerScope;
scope.addEventListener("message", (event) => {
  void core.handle(event.data).then((reply) => {
    if (reply) scope.postMessage(reply.response, reply.transfer);
  });
});
