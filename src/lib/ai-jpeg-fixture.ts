import { encode } from "jpeg-js";

function segment(marker: number, data: Uint8Array): Uint8Array {
  const length = data.length + 2;
  const out = new Uint8Array(2 + length);
  out[0] = 0xff;
  out[1] = marker;
  out[2] = (length >> 8) & 0xff;
  out[3] = length & 0xff;
  out.set(data, 4);
  return out;
}

/** Baseline JPEG plus a real EXIF GPS IFD, a comment, and a restart interval. */
export function cameraJpeg(secret: string): Uint8Array {
  const raw = encode({ data: new Uint8Array(16 * 16 * 4).fill(180), width: 16, height: 16 }, 60).data;
  const text = new TextEncoder().encode(`${secret}\0`);
  const descOffset = 38;
  const gpsOffset = descOffset + text.length;
  const rationalOffset = gpsOffset + 18;
  const tiff = new Uint8Array(rationalOffset + 24);
  const view = new DataView(tiff.buffer);
  tiff[0] = 0x49;
  tiff[1] = 0x49;
  tiff[2] = 0x2a;
  view.setUint32(4, 8, true);
  view.setUint16(8, 2, true);
  view.setUint16(10, 0x010e, true);
  view.setUint16(12, 2, true);
  view.setUint32(14, text.length, true);
  view.setUint32(18, descOffset, true);
  view.setUint16(22, 0x8825, true);
  view.setUint16(24, 4, true);
  view.setUint32(26, 1, true);
  view.setUint32(30, gpsOffset, true);
  tiff.set(text, descOffset);
  view.setUint16(gpsOffset, 1, true);
  view.setUint16(gpsOffset + 2, 0x0002, true);
  view.setUint16(gpsOffset + 4, 5, true);
  view.setUint32(gpsOffset + 6, 3, true);
  view.setUint32(gpsOffset + 10, rationalOffset, true);
  for (const [index, value] of [37, 1, 48, 1, 30, 1].entries()) view.setUint32(rationalOffset + index * 4, value, true);
  const payload = new Uint8Array(6 + tiff.length);
  payload.set(new TextEncoder().encode("Exif\0\0"), 0);
  payload.set(tiff, 6);
  const extra = [segment(0xe1, payload), segment(0xfe, new TextEncoder().encode(secret)), segment(0xdd, Uint8Array.of(0x00, 0x10))];
  const size = extra.reduce((sum, part) => sum + part.length, raw.length);
  const out = new Uint8Array(size);
  out[0] = raw[0]!;
  out[1] = raw[1]!;
  let offset = 2;
  for (const part of extra) {
    out.set(part, offset);
    offset += part.length;
  }
  out.set(raw.subarray(2), offset);
  return out;
}
