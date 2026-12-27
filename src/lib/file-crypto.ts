/** Client-only. Password never leaves the browser. */

import { DROP_MAGIC as MAGIC, isSealedMagic } from "./drop-magic.ts";

export { isSealedMagic };
const ITERATIONS = 210_000;

function enc() {
  return new TextEncoder();
}

function dec() {
  return new TextDecoder();
}

async function keyFromPassword(password: string, salt: Uint8Array) {
  const material = await crypto.subtle.importKey("raw", enc().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: new Uint8Array(salt), iterations: ITERATIONS, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function sealDrop(file: File, password: string): Promise<Uint8Array> {
  if (password.trim().length < 8) throw new Error("Password must be 8 characters or more.");
  const salt = crypto.getRandomValues(new Uint8Array(16)) as Uint8Array<ArrayBuffer>;
  const iv = crypto.getRandomValues(new Uint8Array(12)) as Uint8Array<ArrayBuffer>;
  const key = await keyFromPassword(password, salt);
  const raw = new Uint8Array(await file.arrayBuffer());
  const nameBytes = enc().encode(file.name.slice(0, 180));
  const header = new Uint8Array(2 + nameBytes.length + raw.length);
  header[0] = (nameBytes.length >> 8) & 0xff;
  header[1] = nameBytes.length & 0xff;
  header.set(nameBytes, 2);
  header.set(raw, 2 + nameBytes.length);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, header));
  const out = new Uint8Array(8 + salt.length + iv.length + cipher.length);
  out.set(enc().encode(MAGIC), 0);
  out.set(salt, 8);
  out.set(iv, 24);
  out.set(cipher, 36);
  return out;
}

export async function openDrop(bytes: Uint8Array, password: string): Promise<{ filename: string; blob: Blob }> {
  if (password.trim().length < 8) throw new Error("Password must be 8 characters or more.");
  if (bytes.length < 40) throw new Error("That drop is empty or damaged.");
  const magic = dec().decode(bytes.slice(0, 8));
  if (!isSealedMagic(magic)) throw new Error("Not a CROK drop.");
  const salt = bytes.slice(8, 24);
  const iv = bytes.slice(24, 36);
  const cipher = bytes.slice(36);
  const key = await keyFromPassword(password, salt);
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher));
  } catch {
    throw new Error("Wrong password. The shop cannot restore this file.");
  }
  const nameLen = (plain[0] << 8) | plain[1];
  const filename = dec().decode(plain.slice(2, 2 + nameLen)) || "file";
  const body = plain.slice(2 + nameLen);
  return { filename, blob: new Blob([body], { type: "application/octet-stream" }) };
}

export const DROP_CHUNK = 1_200_000;

export function splitChunks(bytes: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += DROP_CHUNK) {
    out.push(bytes.slice(i, i + DROP_CHUNK));
  }
  return out.length ? out : [new Uint8Array()];
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}
