/**
 * The office file name. The stored name has no extension. The box and Save to
 * job show `name.ext`. The tab rename and the filename box both use this.
 */

const BAD = /[\\/:*?"<>|\u0000-\u001f]/;

export type OfficeName =
  | { ok: true; name: string; filename: string }
  | { ok: false; error: string };

export function officeBaseName(raw: string, ext: string): OfficeName {
  const extension = String(ext ?? "").replace(/^\./, "").trim().toLowerCase();
  if (!extension || !/^[a-z0-9]{1,8}$/.test(extension)) {
    return { ok: false, error: "That file has no extension." };
  }
  let text = String(raw ?? "").trim();
  if (!text) return { ok: false, error: "Name the file first." };
  const suffix = `.${extension}`;
  if (text.toLowerCase().endsWith(suffix)) text = text.slice(0, -suffix.length).trim();
  const other = /\.([A-Za-z0-9]{1,8})$/.exec(text);
  if (other && other[1].toLowerCase() !== extension) {
    return { ok: false, error: `Keep the .${extension} extension.` };
  }
  if (!text || text === "." || text.endsWith(".")) return { ok: false, error: "Name the file first." };
  if (BAD.test(text)) return { ok: false, error: "That name has a character a file name can't use." };
  if (text.length > 80) return { ok: false, error: "That name is too long." };
  return { ok: true, name: text, filename: `${text}.${extension}` };
}
