/**
 * Client stand-in for node builtins that a few shared modules import.
 * The dev client evaluates those imports. The real modules stay on the server.
 */
function serverOnly(name: string): never {
  throw new Error(`${name} runs on the server.`);
}

export const inflateRawSync = () => serverOnly("zlib");
export const deflateRawSync = () => serverOnly("zlib");
export const crc32 = () => serverOnly("zlib");

export function randomUUID(): string {
  return "00000000-0000-4000-8000-000000000000";
}
export function randomBytes(size = 16): Uint8Array {
  return new Uint8Array(size);
}
export function createHash() {
  return {
    update() {
      return this;
    },
    digest() {
      return "";
    },
  };
}
export function createHmac() {
  return createHash();
}
export const createCipheriv = () => serverOnly("crypto");
export const createDecipheriv = () => serverOnly("crypto");
export function timingSafeEqual(): boolean {
  return false;
}
