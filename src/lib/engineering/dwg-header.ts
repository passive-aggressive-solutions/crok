/** CROK Vault takes any file type. The rules for a file are in file-type.ts. */

/**
 * DWG versions from AC10 onward. PDF and EXE are not drawings.
 * LibreDWG 0.13 reads through AC1032 (AutoCAD 2018). A later AC10 version is not previewed.
 */
const DWG_MAGIC = "AC10";
export const DWG_VERSION_MAX = 1032;

/**
 * True when the first four bytes are the AC10 magic.
 * A PDF (`%PDF`) or an EXE (`MZ`) is refused even before that compare.
 */
export function acceptDwgHeader(bytes: Uint8Array): boolean {
  if (bytes.length < DWG_MAGIC.length) return false;
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) return false;
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return false;
  let head = "";
  for (let i = 0; i < DWG_MAGIC.length; i += 1) head += String.fromCharCode(bytes[i]!);
  return head === DWG_MAGIC;
}

/** The six-character version, such as AC1032, when the magic matches and the bytes are printable. */
export function dwgVersionCode(bytes: Uint8Array): string | null {
  if (!acceptDwgHeader(bytes) || bytes.length < 6) return null;
  let code = "";
  for (let i = 0; i < 6; i += 1) {
    const byte = bytes[i]!;
    if (byte < 0x20 || byte > 0x7e) return null;
    code += String.fromCharCode(byte);
  }
  return code;
}

/** True for AC1001 through AC1032. A newer code is a DWG this host cannot convert. */
export function dwgVersionSupported(bytes: Uint8Array): boolean {
  const code = dwgVersionCode(bytes);
  if (!code || !/^AC1\d{3}$/.test(code)) return false;
  const version = Number(code.slice(2));
  return version >= 1001 && version <= DWG_VERSION_MAX;
}

/** A PDF plot starts with the %PDF header. */
export function acceptPdfHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

/** ASCII DXF. The first records are group 0 / SECTION. */
export function acceptDxfHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || bytes.length > 32 * 1024 * 1024) return false;
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) return false;
  let text = "";
  const take = Math.min(bytes.length, 80);
  for (let i = 0; i < take; i += 1) {
    const code = bytes[i]!;
    if (code === 0) return false;
    text += String.fromCharCode(code);
  }
  const flat = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trimStart();
  // A 999 comment group may sit in front of the first section. That is still a DXF.
  return /^(?:999\n[^\n]*\n\s*)*0\nSECTION/.test(flat);
}

/**
 * A preview cache is DXF when it opens with a section, or with a 999 comment group and then a section.
 * Upload uses the same rule in `acceptDxfHeader`.
 */
export function looksLikeDxf(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  let text = "";
  const take = Math.min(bytes.length, 240);
  for (let i = 0; i < take; i += 1) {
    const code = bytes[i]!;
    if (code === 0) return false;
    text += String.fromCharCode(code);
  }
  const flat = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trimStart();
  return /^(?:999\n[^\n]*\n\s*)*0\nSECTION/.test(flat);
}

/** PNG, JPEG, or WEBP. */
export function acceptImageHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  return bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
}

export type VaultKind = "dwg" | "dxf" | "pdf" | "image" | "other";

export function vaultKind(filename: string): VaultKind {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith(".dwg")) return "dwg";
  if (lower.endsWith(".dxf")) return "dxf";
  if (lower.endsWith(".pdf")) return "pdf";
  if (/\.(png|jpe?g|webp)$/.test(lower)) return "image";
  return "other";
}
