/**
 * The request socket, kept for the life of the request.
 * Server only. The browser bundle does not import this file.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const peers = new AsyncLocalStorage<string>();

export function withSocketAddress<T>(socketAddress: string, fn: () => T): T {
  return peers.run(socketAddress, fn);
}

export function currentSocketAddress(): string {
  return peers.getStore() ?? "";
}
