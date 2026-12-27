import { createHash, randomBytes } from "node:crypto";
import type { VolumeExpiry } from "./file-expiry.ts";

/** Same shop, or the platform developer who is allowed to cross. */
export function assertSameShop(objectShop: string, callerShop: string, bypass = false): void {
  const objectId = objectShop.trim();
  const callerId = callerShop.trim();
  if (!objectId) throw new Error("That file has no shop.");
  if (bypass) return;
  if (objectId !== callerId) throw new Error("That file is on another shop.");
}

export function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Host object ids are alphanumeric, 8 to 32 characters, matching the files host. */
export function newObjectId(prefix: string): string {
  const tag = prefix.replace(/[^a-z0-9]/gi, "").slice(0, 6).toLowerCase();
  return `${tag}${randomBytes(12).toString("hex")}`.slice(0, 32);
}

export function cleanObjectId(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 32);
  if (clean.length < 8) throw new Error("Bad file id");
  return clean;
}

export type VolumeEndpoint = {
  url: string;
  token: string;
  dataset: string;
  shopId: string;
  volumeId: number;
};

/** Headers for one object on one module volume. Shop is part of the path. */
export function volumeRequestHeaders(target: VolumeEndpoint, extra: Record<string, string> = {}): Record<string, string> {
  return {
    authorization: `Bearer ${target.token}`,
    "x-drop-token": target.token,
    "x-volume-dataset": target.dataset,
    "x-shop-id": target.shopId,
    ...extra,
  };
}

/**
 * Read-back must match before a caller deletes the source.
 * A short read, a different hash, or a missing object is a miss.
 */
export function copyVerified(original: Buffer, readBack: Buffer | null): boolean {
  if (!readBack) return false;
  if (readBack.length !== original.length) return false;
  return sha256Hex(readBack) === sha256Hex(original);
}

/** Headers for the files host. Only a configured Keep-for sends x-expires. */
export function expiryRequestHeaders(expiry?: VolumeExpiry): Record<string, string> {
  if (expiry?.mode === "retain") {
    return { "x-retention": "retain", "x-expires": String(expiry.until) };
  }
  return { "x-retention": "none" };
}

function headerToken(value: string, fallback: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 80);
  return cleaned || fallback;
}

/** Who asked for a delete, and why. The files host copies these into its journal. */
export function fileDeleteHeaders(actor: string, reason: string): Record<string, string> {
  return {
    "x-delete-actor": headerToken(actor, "app"),
    "x-delete-reason": headerToken(reason, "explicit"),
  };
}
