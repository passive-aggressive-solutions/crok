import { ImportError } from "../shared-import-meta.ts";
import { CONNECT_PROVIDERS, type ConnectAdapter, type ConnectProvider } from "./types.ts";

const adapters = new Map<ConnectProvider, ConnectAdapter>();

export function registerConnector(adapter: ConnectAdapter): void {
  if (!(CONNECT_PROVIDERS as readonly string[]).includes(adapter.id)) {
    throw new ImportError("That connection is not installed.");
  }
  adapters.set(adapter.id, adapter);
}

export function connectorFor(id: string): ConnectAdapter {
  const found = adapters.get(id as ConnectProvider);
  if (!found) throw new ImportError("That connection is not installed.");
  return found;
}

export function registeredConnectors(): ConnectAdapter[] {
  return CONNECT_PROVIDERS.map((id) => adapters.get(id)).filter((a): a is ConnectAdapter => !!a);
}
