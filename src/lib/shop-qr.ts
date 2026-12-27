import QRCode from "qrcode";

type QrFn = {
  toDataURL?: (text: string, opts: Record<string, unknown>) => Promise<string>;
  toString?: (text: string, opts: Record<string, unknown>) => Promise<string>;
  default?: {
    toDataURL?: (text: string, opts: Record<string, unknown>) => Promise<string>;
    toString?: (text: string, opts: Record<string, unknown>) => Promise<string>;
  };
};

function api() {
  const mod = QRCode as unknown as QrFn;
  return {
    toDataURL: mod.toDataURL ?? mod.default?.toDataURL,
    toString: mod.toString ?? mod.default?.toString,
  };
}

const OPTS = {
  margin: 4,
  errorCorrectionLevel: "L" as const,
  color: { dark: "#000000", light: "#ffffff" },
};

export async function totpQrPng(url: string): Promise<string> {
  const { toDataURL } = api();
  if (!toDataURL) return "";
  return toDataURL(url, { ...OPTS, type: "image/png", width: 400 });
}

export async function totpQrSvg(url: string): Promise<string> {
  const { toString } = api();
  if (!toString) return "";
  return toString(url, { ...OPTS, type: "svg", width: 400 });
}
