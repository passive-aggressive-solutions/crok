/**
 * Time and size for one request. Each long job has its own clock.
 * JSON is held to the size cap. Streams and binary responses are passed through.
 * A disconnect is a closed connection, not a 500.
 */
import { randomBytes } from "node:crypto";
import { isClientAbort } from "../../src/lib/client-abort.ts";
import { socketAddressFrom } from "../../src/lib/client-ip.ts";
import { withSocketAddress } from "../../src/lib/client-peer.ts";
import {
  requestBudget,
  requestCapLog,
  requestCapMessage,
  responseCappedAsJson,
  responseMaxBytes,
} from "../../src/lib/request-cap-core.ts";

interface BoundEvent {
  url: URL;
  req: Request;
}

function refId(): string {
  return randomBytes(4).toString("hex");
}

function requestBytes(req: Request | undefined): number {
  const raw = req?.headers?.get?.("content-length");
  const n = Number(raw || "");
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function refuse(ref: string, kind: "time" | "size"): Response {
  return new Response(JSON.stringify({ message: requestCapMessage(ref, kind), ref }), {
    status: kind === "time" ? 504 : 413,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-crok-ref": ref,
      "x-crok-cap": kind,
    },
  });
}

export default async function crokBoundMiddleware(
  event: BoundEvent,
  next: () => unknown | Promise<unknown>,
): Promise<unknown> {
  const started = Date.now();
  const route = event.url?.pathname || "/";
  const ref = refId();
  const budget = requestBudget(route, requestBytes(event.req));
  const cap = responseMaxBytes();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timed = new Promise<Response>((resolve) => {
    timer = setTimeout(() => resolve(refuse(ref, "time")), budget.ms);
  });
  const log = (bytes: number, outcome: string) => {
    console.info(requestCapLog({ ref, route, ms: Date.now() - started, bytes, outcome, budget: budget.name }));
  };
  try {
    const result = await withSocketAddress(socketAddressFrom(event), () => Promise.race([Promise.resolve(next()), timed]));
    if (timer) clearTimeout(timer);
    if (!(result instanceof Response)) {
      log(0, "ok");
      return result;
    }
    if (result.headers.get("x-crok-cap")) {
      log(0, result.headers.get("x-crok-cap") || "time");
      return result;
    }
    const declared = Number(result.headers.get("content-length") || "");
    const json = responseCappedAsJson(result.headers.get("content-type"));
    if (json && Number.isFinite(declared) && declared > cap) {
      log(declared, "size");
      return refuse(ref, "size");
    }
    if (!json || !result.body) {
      log(Number.isFinite(declared) ? declared : 0, "ok");
      return result;
    }
    const reader = result.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      bytes += step.value.byteLength;
      if (bytes > cap) {
        await reader.cancel().catch(() => undefined);
        log(bytes, "size");
        return refuse(ref, "size");
      }
      chunks.push(step.value);
    }
    log(bytes, "ok");
    return new Response(Buffer.concat(chunks.map((c) => Buffer.from(c))), {
      status: result.status,
      statusText: result.statusText,
      headers: result.headers,
    });
  } catch (err) {
    if (timer) clearTimeout(timer);
    if (isClientAbort(err) || event.req?.signal?.aborted) {
      log(0, "aborted");
      return new Response(null, { status: 499, headers: { connection: "close", "x-crok-ref": ref } });
    }
    throw err;
  }
}
