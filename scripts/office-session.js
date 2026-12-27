#!/usr/bin/env node
/**
 * CROK office signer + My Files (the per-user cubby). Runs on the office container (host
 * side, not in the onlyoffice container) as systemd unit crok-office-session.
 * Primary paths are /crok/session, /crok/file, /crok/callback, and /crok/sample.
 * /boss/* is a deprecated alias for one release (saved editors still call
 * /boss/callback). Remove the /boss alias after the next release.
 * The container nginx proxies both prefixes here (prefix stripped). The signer
 * also accepts either prefix itself.
 *
 * Every user endpoint needs a ticket minted by CROK, in ?ticket= or
 * "Authorization: Bearer"; the uid comes only from that ticket. Admin endpoints
 * need a ticket that also carries role "admin" (minted server-side only).
 *
 * Office (unchanged contract):
 *   GET  /docs?kind                     -> this user's files of an office kind (all folders)
 *   GET  /docs/<id>                     -> one doc (or pending new doc)
 *   POST /docs/<id>/rename {name} | /delete | /forcesave
 *   GET  /session?kind&pane&doc=<id>|new|slot[&name=] -> signed DocEditor config (+ crokDoc)
 * My Files:
 *   GET  /cubby/index                   -> {files, folders, usage} (creates the cubby lazily)
 *   POST /cubby/ensure                  -> {usage}
 *   GET  /cubby/usage | /cubby/search?q= | /cubby/trash | /cubby/audit
 *   POST /cubby/folders/create {path} | /rename {from,to} | /delete {path}
 *   GET  /cubby/uploads                 -> unfinished uploads (for resume)
 *   POST /cubby/uploads {name,folder,size} -> {upload}   (quota + 2 GB checks)
 *   GET  /cubby/uploads/<u>             -> {upload} (received bytes, for resume)
 *   PUT  /cubby/uploads/<u>?offset=N    body = chunk (<= 8 MB), header x-chunk-sha256
 *   POST /cubby/uploads/<u>/complete {sha256?} | /cancel
 *   GET  /cubby/files/<id>              -> {file}
 *   GET  /cubby/files/<id>/link?mode=inline|download -> {url, expiresAt} (short-lived, signed)
 *   POST /cubby/files/<id>/rename {name} | /move {folder} | /delete (to trash)
 *   POST /cubby/trash/<id>/restore | /purge
 *   POST /cubby/admin/transfer {from,to,label}   (admin ticket; audited)
 *   POST /cubby/admin/quota {uid,bytes|null}     (admin ticket; audited)
 * Signed, no ticket:
 *   GET  /file/<uid>/<id>?v&exp&sig      -> stored office file (document server)
 *   GET  /sample/<kind>.<ext>?exp&sig   -> blank template (document server, 10 min)
 *   GET  /cubby/get/<uid>/<id>/<name>?m&exp&sig -> download / preview (Range ok)
 *   POST /callback?u&d&k&s               -> save callback (JWT verified)
 * CLI: node office-session.js --purge [--now=<ISO>]  (daily timer: trash > 30 days,
 *   stale uploads > 48 h, unsaved new docs > 7 days)
 * CLI: node office-session.js --doctor
 *   Office health for the scanner. Exits 1 until the authenticated gateway
 *   answers with the bearer from /etc/crok-office.env. Prints one line.
 *   The URL, the bearer, and the certificate are not printed.
 *
 * Store (default /var/lib/crok-office; /var/lib/boss-office only if that old
 * directory exists and the new one does not; CROK_OFFICE_STORE overrides both.
 * On the office container the live store is often /var/lib/crok-cubby via that env):
 *   <uid>/docs/<id>.json + <id>.<docx|xlsx|pptx|pdf> (office kinds) or <id>.blob
 *   <uid>/docs/.pending/ (opened "new", nothing saved yet), docs/.trash/,
 *   docs/.slots.json + docs/.migrated/ (pre-document-model tabs),
 *   <uid>/uploads/<u>.json + <u>.part, <uid>/folders.json, <uid>/settings.json
 *   (quota override), <uid>/audit.log (JSON lines: who/what/when, never contents).
 *
 * Secrets (never logged): OnlyOffice JWT secret from local.json;
 * OFFICE_TICKET_SECRET from the process environment (same value in /etc/crok/env.d).
 * On the office container the unit should load /etc/crok-office.env.
 */
"use strict";
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");

function configuredEnv(value) {
  const v = String(value ?? "").trim();
  return v.length > 0 && !/^change_me$/i.test(v);
}
const officeLegacyWarned = new Set();
/**
 * CROK_* wins. The old BOSS_* name is read for one release and warned once.
 * @param {string} name
 * @param {string} legacy
 * @param {NodeJS.ProcessEnv} [env]
 * @param {(line: string) => void} [log]
 * @param {Set<string>} [warned]
 */
function readOfficeEnv(name, legacy, env = process.env, log = console.warn, warned = officeLegacyWarned) {
  const primary = String(env[name] ?? "").trim();
  if (configuredEnv(primary)) return primary;
  const old = String(env[legacy] ?? "").trim();
  if (!configuredEnv(old)) return "";
  if (!warned.has(legacy)) {
    warned.add(legacy);
    log(`[crok] ${legacy} is a legacy name, rename to ${name}`);
  }
  return old;
}
const PORT = Number(readOfficeEnv("CROK_OFFICE_PORT", "BOSS_OFFICE_PORT") || 8219);
const HOST = readOfficeEnv("CROK_OFFICE_HOST", "BOSS_OFFICE_HOST") || "127.0.0.1";
const ORIGIN = "https://office.crok.us.com";
const STORE_DEFAULT = "/var/lib/crok-office";
const STORE_LEGACY = "/var/lib/boss-office";
/**
 * Neither env name is set. Prefer the new directory. Use the old one only when
 * it is the directory that actually exists.
 * @param {(p: string) => boolean} [exists]
 */
function defaultOfficeStore(exists = (p) => fs.existsSync(p)) {
  if (exists(STORE_DEFAULT)) return STORE_DEFAULT;
  if (exists(STORE_LEGACY)) return STORE_LEGACY;
  return STORE_DEFAULT;
}
const STORE = readOfficeEnv("CROK_OFFICE_STORE", "BOSS_OFFICE_STORE") || defaultOfficeStore();
const DS_LOCAL = readOfficeEnv("CROK_OFFICE_DS_LOCAL", "BOSS_OFFICE_DS_LOCAL") || "http://127.0.0.1:80";
const TICKET_SECRET = String(process.env.OFFICE_TICKET_SECRET || "");
const GiB = 1024 * 1024 * 1024;
const MAX_FILE = 200 * 1024 * 1024; // office save results
const MAX_UPLOAD = 2 * GiB;
const DEFAULT_QUOTA = 10 * GiB;
const MAX_QUOTA = 2048 * GiB;
const CHUNK = 8 * 1024 * 1024;
const OFFICE_SCAN_NO_BEARER =
  "Virus scanner unavailable. The office signer has no bearer for the authenticated gateway. Uploads are rejected until that gateway answers.";
/**
 * Same ceiling as gatewayFileDeadline: at least 300s, about 5s per MiB, at most
 * 2400s. CLAMAV_FILE_TIMEOUT_MS replaces that wait when it is in range.
 * Inlined on purpose. This file is evaluated with vm.runInContext in tests,
 * and that context has no dynamic import callback.
 */
function officeScanDeadline(bytes) {
  const cap = 2_400_000;
  const raw = String(process.env.CLAMAV_FILE_TIMEOUT_MS ?? "").trim();
  if (raw) {
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 1_000 && n <= cap) return n;
  }
  const mb = Math.ceil(Math.max(0, Number(bytes) || 0) / (1024 * 1024));
  return Math.min(cap, Math.max(300_000, mb * 5_000));
}
let officeTest = null;
/** Tests call this. A running signer never does, so the hook stays empty. */
function setOfficeTestHooks(hooks) {
  officeTest = hooks || null;
}
function scanClient() {
  if (officeTest && officeTest.scan) return officeTest.scan;
  return require("./clamd-instream.cjs");
}
function officeBearer(env) {
  const token = String(env.CLAMAV_TOKEN ?? "").trim();
  if (!token || /^change_me$/i.test(token)) return "";
  return token;
}
function redactScanDetail(detail, env) {
  let text = String(detail || "Virus scanner unavailable. The file was not saved.").replace(/[\r\n]/g, " ");
  for (const name of ["CLAMAV_TOKEN", "CLAMAV_URL", "CLAMAV_CA_FILE", "CLAMAV_CF_ACCESS_ID", "CLAMAV_CF_ACCESS_SECRET"]) {
    const value = String(env[name] ?? "").trim();
    if (value.length >= 6) text = text.split(value).join("[redacted]");
  }
  return text;
}
/** Fails closed until the gateway answers with the bearer. Values are not included. */
async function officeScannerDoctor(env = process.env) {
  if (!officeBearer(env)) return { ok: false, detail: OFFICE_SCAN_NO_BEARER };
  try {
    const row = await scanClient().probe(env, 3000);
    return { ok: !!row.ok, detail: redactScanDetail(row.detail, env) };
  } catch {
    return { ok: false, detail: "Virus scanner unavailable. The file was not saved." };
  }
}
function reportOfficeScanner() {
  return officeScannerDoctor(process.env).then(
    (row) => {
      const stream = row.ok ? process.stdout : process.stderr;
      stream.write(`${row.detail}\n`);
      return row;
    },
    () => {
      process.stderr.write("Virus scanner unavailable. The file was not saved.\n");
      return { ok: false, detail: "Virus scanner unavailable. The file was not saved." };
    },
  );
}
const MAX_BODY = 1024 * 1024;
const FILE_TTL = 10 * 60;
const LINK_TTL = 15 * 60;
const PENDING_TTL_MS = 7 * 24 * 3600 * 1000;
const UPLOAD_TTL_MS = 48 * 3600 * 1000;
const TRASH_DAYS = 30;
// Browser CORS for the office signer on the office container. Exact Origin header match
// only: no localhost, no wildcard, no suffix.
//
// The two public origins are always allowed. CROK_OFFICE_ALLOWED_ORIGINS (in
// /etc/crok-office.env on the office container) adds more exact origins, comma- or
// space-separated, for the LAN and overlay VPN entries, for example:
//   CROK_OFFICE_ALLOWED_ORIGINS=https://192.0.2.32,https://node1.overlay.example:8443
// An entry must be a bare origin (scheme://host[:port], no path or slash).
// "*", "null", paths, and anything that is not an http(s) origin are ignored.
// The public URL and the sign-in trusted-origin list do not add origins here.
const DEFAULT_ALLOWED_ORIGINS = Object.freeze(["https://crok.us.com", "https://staging.crok.us.com"]);

/** A bare http(s) origin, exactly as a browser sends it in the Origin header. */
function bareOrigin(value) {
  const text = String(value ?? "").trim();
  if (!/^https?:\/\/[^\s/?#@]+$/i.test(text)) return "";
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    // "https://Host" or a default port is not what a browser sends; keep exact matching.
    return url.origin === text ? text : "";
  } catch {
    return "";
  }
}

/**
 * Default origins plus the valid entries of CROK_OFFICE_ALLOWED_ORIGINS.
 * @param {Record<string, string | undefined>} [env]
 */
function allowedOriginsFrom(env = process.env) {
  const out = [...DEFAULT_ALLOWED_ORIGINS];
  for (const part of String(env.CROK_OFFICE_ALLOWED_ORIGINS ?? "").split(/[,\s]+/)) {
    const origin = bareOrigin(part);
    if (origin && !out.includes(origin)) out.push(origin);
  }
  return Object.freeze(out);
}

const ALLOWED_ORIGINS = allowedOriginsFrom();
const ALLOW = new Set(ALLOWED_ORIGINS);
function originAllowed(origin) {
  return ALLOW.has(String(origin ?? ""));
}
const SAMPLES = {
  cell: { documentType: "cell", fileType: "xlsx", label: "Spreadsheet", url: `${ORIGIN}/crok/samples/new.xlsx` },
  word: { documentType: "word", fileType: "docx", label: "Document", url: `${ORIGIN}/crok/samples/new.docx` },
  slide: { documentType: "slide", fileType: "pptx", label: "Slides", url: `${ORIGIN}/crok/samples/new.pptx` },
  pdf: { documentType: "pdf", fileType: "pdf", label: "PDF", url: `${ORIGIN}/crok/samples/new.pdf` },
};
const OFFICE_FOLDER = "Office";
// Auto-created folders: keep their name and stay (same rule as src/lib/folder-trash-core.ts MY_FILES_LOCKED).
const MY_FILES_LOCKED = [OFFICE_FOLDER, "Transferred"];
const lockedFolder = (f) => MY_FILES_LOCKED.includes(f);
const MIME = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pdf: "application/pdf",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  rtf: "application/rtf",
  csv: "text/csv",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  xml: "application/xml",
  html: "text/html",
  htm: "text/html",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  heic: "image/heic",
  tif: "image/tiff",
  tiff: "image/tiff",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  flac: "audio/flac",
  zip: "application/zip",
  "7z": "application/x-7z-compressed",
  dwg: "application/acad",
  dxf: "image/vnd.dxf",
};
// Shown in the browser (preview); everything else is always a download.
const INLINE_OK = new Set(["pdf", "png", "jpg", "jpeg", "gif", "webp", "bmp", "mp4", "m4v", "webm", "mov", "mp3", "wav", "m4a", "ogg", "flac", "txt"]);

function refuseToStart() {
  if (TICKET_SECRET.length < 32) {
    process.stderr.write("OFFICE_TICKET_SECRET missing or too short; refusing to start\n");
    process.exit(1);
  }
  // On the office container the store is the encrypted knox/cubby dataset. If it is not mounted
  // the bind-mount target is an empty directory: refuse to run rather than write there.
  if (process.env.CROK_CUBBY_MARKER === "1" && !fs.existsSync(path.join(STORE, ".crok-cubby"))) {
    process.stderr.write(`${STORE}/.crok-cubby missing (knox/cubby not mounted?); refusing to start\n`);
    process.exit(1);
  }
}
// ---------- crypto helpers ----------
function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function unb64url(s) {
  return Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");
}
function hmac(key, data) {
  return crypto.createHmac("sha256", key).update(data).digest();
}
function same(a, b) {
  const x = Buffer.isBuffer(a) ? a : Buffer.from(String(a));
  const y = Buffer.isBuffer(b) ? b : Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
// New links use the crok tags. Verification still accepts the old tags so links
// already issued keep working. Remove the boss-office-* tags after the next release.
const FILE_LABEL = "crok-office-file-v1";
const FILE_LABEL_OLD = "boss-office-file-v1";
const CALLBACK_LABEL = "crok-office-callback-v1";
const CALLBACK_LABEL_OLD = "boss-office-callback-v1";
const FILE_KEY = hmac(TICKET_SECRET, FILE_LABEL);
const FILE_KEY_OLD = hmac(TICKET_SECRET, FILE_LABEL_OLD);
const CALLBACK_KEY = hmac(TICKET_SECRET, CALLBACK_LABEL);
const CALLBACK_KEY_OLD = hmac(TICKET_SECRET, CALLBACK_LABEL_OLD);
function macOk(keys, message, sig) {
  return keys.some((key) => same(b64url(hmac(key, message)), sig));
}

let jwtCache = { at: 0, secret: "" };
function jwtSecret() {
  if (officeTest && officeTest.jwt) return officeTest.jwt;
  const now = Date.now();
  if (jwtCache.secret && now - jwtCache.at < 60_000) return jwtCache.secret;
  const json = JSON.parse(fs.readFileSync("/etc/onlyoffice/documentserver/local.json", "utf8"));
  const secret = json?.services?.CoAuthoring?.secret?.session?.string;
  if (!secret) throw new Error("session.string missing");
  jwtCache = { at: now, secret: String(secret) };
  return jwtCache.secret;
}
function signJwt(payload, secret) {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  return `${header}.${body}.${b64url(hmac(secret, `${header}.${body}`))}`;
}
/** Verify an HS256 JWT; returns the payload or null. */
function verifyJwt(token, secret) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  let header;
  try {
    header = JSON.parse(unb64url(parts[0]).toString("utf8"));
  } catch {
    return null;
  }
  if (!header || header.alg !== "HS256") return null;
  if (!same(b64url(hmac(secret, `${parts[0]}.${parts[1]}`)), parts[2])) return null;
  let payload;
  try {
    payload = JSON.parse(unb64url(parts[1]).toString("utf8"));
  } catch {
    return null;
  }
  const now = Math.floor(Date.now() / 1000);
  if (payload && typeof payload.exp === "number" && payload.exp < now - 30) return null;
  if (payload && typeof payload.nbf === "number" && payload.nbf > now + 30) return null;
  return payload;
}

// ---------- ids & names ----------
const UID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PANE_RE = /^[A-Za-z0-9]{1,8}$/;
const DOC_RE = /^[a-f0-9]{16}$/;
function kindOf(raw) {
  return raw === "word" || raw === "slide" || raw === "pdf" || raw === "cell" ? raw : null;
}
function storedKind(raw) {
  return kindOf(raw) || (raw === "file" ? "file" : null);
}
function kindForExt(ext) {
  for (const k of Object.keys(SAMPLES)) if (SAMPLES[k].fileType === ext) return k;
  return "file";
}
function paneOf(raw) {
  const p = String(raw || "1");
  return PANE_RE.test(p) ? p : null;
}
function newDocId() {
  return crypto.randomBytes(8).toString("hex");
}
function cleanName(raw, max = 80) {
  return String(raw || "")
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}
/** "Report final.DOCX" -> { name: "Report final", ext: "docx" } */
function splitName(raw) {
  const s = cleanName(raw, 180);
  const m = /^(.*\S)\.([A-Za-z0-9]{1,10})$/.exec(s);
  return m ? { name: m[1].trim(), ext: m[2].toLowerCase() } : { name: s, ext: "" };
}
/** "a / b/c" -> "a/b/c"; "" = top level; null = not allowed. */
function cleanFolder(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s || s === "/") return "";
  const segs = s.split("/").map((x) => cleanName(x, 60)).filter((x) => x.length);
  if (!segs.length || segs.length > 8 || segs.some((x) => x === "." || x === ".." || x.startsWith("."))) return null;
  const out = segs.join("/");
  return out.length <= 255 ? out : null;
}
const extOf = (d) => (typeof d.ext === "string" ? d.ext : SAMPLES[d.kind] ? SAMPLES[d.kind].fileType : "");
const folderOf = (d) => (typeof d.folder === "string" ? d.folder : SAMPLES[d.kind] ? OFFICE_FOLDER : "");
const displayName = (d) => (extOf(d) ? `${d.name}.${extOf(d)}` : d.name);
const mimeOf = (ext) => MIME[ext] || "application/octet-stream";
const inFolder = (folder, root) => folder === root || folder.startsWith(`${root}/`);

/** Ticket = b64url(JSON{uid,exp[,role]}) "." b64url(HMAC). Minted by CROK. */
function verifyTicket(raw) {
  const s = String(raw || "");
  const dot = s.indexOf(".");
  if (dot < 1 || s.length > 1024) return null;
  const body = s.slice(0, dot);
  const sig = s.slice(dot + 1);
  if (!same(b64url(hmac(TICKET_SECRET, body)), sig)) return null;
  let data;
  try {
    data = JSON.parse(unb64url(body).toString("utf8"));
  } catch {
    return null;
  }
  const now = Math.floor(Date.now() / 1000);
  if (!data || typeof data.exp !== "number" || data.exp < now || data.exp > now + 15 * 60) return null;
  const uid = String(data.uid || "");
  if (!UID_RE.test(uid)) return null;
  return { uid, admin: data.role === "admin" };
}
function ticketFrom(req, url) {
  const q = url.searchParams.get("ticket");
  if (q) return q;
  const auth = String(req.headers.authorization || "");
  return auth.startsWith("Bearer ") ? auth.slice(7) : "";
}

// ---------- storage ----------
const userDir = (uid) => path.join(STORE, uid);
const docsDir = (uid) => path.join(userDir(uid), "docs");
const pendingDir = (uid) => path.join(docsDir(uid), ".pending");
const trashDir = (uid) => path.join(docsDir(uid), ".trash");
const uploadsDir = (uid) => path.join(userDir(uid), "uploads");
const docFile = (uid, id, kind) => path.join(docsDir(uid), `${id}.${SAMPLES[kind].fileType}`);
/** On-disk name of a stored file (never the user's name: an ".json" upload must not hit metadata). */
const blobName = (d) => (SAMPLES[d.kind] ? `${d.id}.${SAMPLES[d.kind].fileType}` : `${d.id}.blob`);
const docMetaPath = (uid, id) => path.join(docsDir(uid), `${id}.json`);
const pendingPath = (uid, id) => path.join(pendingDir(uid), `${id}.json`);
const slotsPath = (uid) => path.join(docsDir(uid), ".slots.json");
const foldersPath = (uid) => path.join(userDir(uid), "folders.json");
const settingsPath = (uid) => path.join(userDir(uid), "settings.json");
const auditPath = (uid) => path.join(userDir(uid), "audit.log");

async function ensureDir(dir) {
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  await fsp.chmod(dir, 0o700);
}
async function exists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}
/** Creates the user's cubby on first use. Returns true when it was new. */
async function ensureUser(uid) {
  await ensureDir(STORE);
  const fresh = !(await exists(userDir(uid)));
  await ensureDir(userDir(uid));
  await ensureDir(docsDir(uid));
  if (fresh) await audit(uid, uid, "create");
  return fresh;
}
async function writeAtomic(target, data) {
  const tmp = `${target}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  const fh = await fsp.open(tmp, "w", 0o600);
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fsp.rename(tmp, target);
}
async function readJson(p) {
  try {
    return JSON.parse(await fsp.readFile(p, "utf8"));
  } catch {
    return null;
  }
}
function validMeta(m, id) {
  return m && m.id === id && storedKind(m.kind) && Number.isInteger(m.version) && m.version >= 0 && typeof m.name === "string";
}
async function readDoc(uid, id) {
  if (!DOC_RE.test(id)) return null;
  const m = await readJson(docMetaPath(uid, id));
  return validMeta(m, id) ? m : null;
}
async function readTrashed(uid, id) {
  if (!DOC_RE.test(id)) return null;
  const m = await readJson(path.join(trashDir(uid), `${id}.json`));
  return validMeta(m, id) ? m : null;
}
async function readPending(uid, id) {
  if (!DOC_RE.test(id)) return null;
  const p = await readJson(pendingPath(uid, id));
  if (p && p.id === id && kindOf(p.kind)) return p;
  return null;
}
async function writeDoc(uid, meta) {
  await writeAtomic(docMetaPath(uid, meta.id), JSON.stringify(meta));
}
async function readSlots(uid) {
  const s = await readJson(slotsPath(uid));
  return s && typeof s === "object" ? s : {};
}
async function listMeta(dir, accept) {
  let names = [];
  try {
    names = await fsp.readdir(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    const m = /^([a-f0-9]{16})\.json$/.exec(n);
    if (!m) continue;
    const d = await readJson(path.join(dir, n));
    if (validMeta(d, m[1]) && accept(d)) out.push(d);
  }
  out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return out;
}
/** Saved files; kind filters office kinds (the office picker sees every folder). */
const listDocs = (uid, kind) => listMeta(docsDir(uid), (d) => !kind || d.kind === kind);
const listTrash = (uid) => listMeta(trashDir(uid), () => true);
async function defaultName(uid, kind) {
  const label = SAMPLES[kind].label;
  const used = new Set((await listDocs(uid, kind)).map((d) => d.name));
  try {
    for (const n of await fsp.readdir(pendingDir(uid))) {
      const p = await readJson(path.join(pendingDir(uid), n));
      if (p && p.kind === kind) used.add(p.name);
    }
  } catch {}
  for (let i = 1; i < 1000; i++) if (!used.has(`${label} ${i}`)) return `${label} ${i}`;
  return `${label} ${Date.now()}`;
}
function publicDoc(d, extra = {}) {
  const ext = extOf(d);
  return {
    id: d.id,
    kind: d.kind,
    name: d.name,
    ext,
    folder: folderOf(d),
    mime: mimeOf(ext),
    version: d.version,
    size: d.size || 0,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    ...extra,
  };
}
function publicTrash(d) {
  const purgeAt = new Date(Date.parse(d.deletedAt || d.updatedAt || 0) + TRASH_DAYS * 86400_000).toISOString();
  return publicDoc(d, { deletedAt: d.deletedAt, purgeAt });
}
/** "name" or "name (2)"... unique (case-insensitive) among saved files in a folder. */
async function uniqueName(uid, folder, name, ext, exceptId) {
  const taken = new Set(
    (await listDocs(uid))
      .filter((d) => d.id !== exceptId && folderOf(d) === folder)
      .map((d) => displayName(d).toLowerCase()),
  );
  const full = (n) => (ext ? `${n}.${ext}` : n).toLowerCase();
  if (!taken.has(full(name))) return name;
  for (let i = 2; i < 10000; i++) if (!taken.has(full(`${name} (${i})`))) return `${name} (${i})`;
  return `${name} ${Date.now()}`;
}
async function readFolders(uid) {
  const f = await readJson(foldersPath(uid));
  return Array.isArray(f && f.folders) ? f.folders.filter((x) => typeof x === "string" && cleanFolder(x) === x && x) : [];
}
async function writeFolders(uid, list) {
  await writeAtomic(foldersPath(uid), JSON.stringify({ folders: [...new Set(list)].sort() }));
}
async function addFolder(uid, folder) {
  if (!folder) return;
  const list = await readFolders(uid);
  if (!list.includes(folder)) await writeFolders(uid, [...list, folder]);
}
/** Stored folders plus every folder a file sits in, with all their parents. */
async function allFolders(uid, docs) {
  const set = new Set();
  const add = (f) => {
    const segs = f.split("/");
    for (let i = 1; i <= segs.length; i++) set.add(segs.slice(0, i).join("/"));
  };
  for (const f of await readFolders(uid)) add(f);
  for (const d of docs) if (folderOf(d)) add(folderOf(d));
  return [...set].sort((a, b) => a.localeCompare(b));
}
async function readSettings(uid) {
  const s = await readJson(settingsPath(uid));
  return s && typeof s === "object" ? s : {};
}
async function dirBytes(dir, skipJson = false) {
  let total = 0;
  let names = [];
  try {
    names = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of names) {
    if (!e.isFile() || (skipJson && e.name.endsWith(".json"))) continue;
    try {
      total += (await fsp.stat(path.join(dir, e.name))).size;
    } catch {}
  }
  return total;
}
async function listUploads(uid) {
  let names = [];
  try {
    names = await fsp.readdir(uploadsDir(uid));
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    const m = /^([a-f0-9]{16})\.json$/.exec(n);
    if (!m) continue;
    const u = await readJson(path.join(uploadsDir(uid), n));
    if (u && u.id === m[1] && Number.isInteger(u.size)) out.push(u);
  }
  return out;
}
/** Bytes on disk (files, previous versions, trash) + space reserved by unfinished uploads. */
async function usage(uid) {
  const settings = await readSettings(uid);
  const quota = Number.isInteger(settings.quotaBytes) && settings.quotaBytes >= 0 ? settings.quotaBytes : DEFAULT_QUOTA;
  const filesBytes = await dirBytes(docsDir(uid), true);
  const trashBytes = await dirBytes(trashDir(uid), true);
  const uploads = await listUploads(uid);
  const uploadBytes = uploads.reduce((a, u) => a + u.size, 0);
  const files = (await listDocs(uid)).length;
  return { used: filesBytes + trashBytes + uploadBytes, quota, filesBytes, trashBytes, uploadBytes, files, maxFile: MAX_UPLOAD, chunkSize: CHUNK };
}

// ---------- audit (who / what / when; never file contents) ----------
async function audit(uid, actor, action, d, extra = {}) {
  const e = { at: new Date().toISOString(), actor, action };
  if (d) {
    e.id = d.id;
    e.name = displayName(d);
    e.folder = folderOf(d);
    if (d.size != null) e.size = d.size;
  }
  Object.assign(e, extra);
  try {
    await ensureDir(userDir(uid));
    await fsp.appendFile(auditPath(uid), `${JSON.stringify(e)}\n`, { mode: 0o600 });
  } catch (err) {
    log(`audit write failed uid=${uid}: ${err && err.message ? err.message : err}`);
  }
}
async function adminAudit(entry) {
  try {
    await ensureDir(path.join(STORE, ".audit"));
    await fsp.appendFile(path.join(STORE, ".audit", "admin.log"), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
  } catch {}
}
async function readAudit(uid, limit = 200) {
  try {
    const lines = (await fsp.readFile(auditPath(uid), "utf8")).trim().split("\n").filter(Boolean);
    return lines.slice(-limit).reverse().map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    }).filter(Boolean);
  } catch {
    return [];
  }
}
// One mutation at a time per user (saves, renames, deletes, migration).
const locks = new Map();
function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(key, next);
  next.finally(() => {
    if (locks.get(key) === next) locks.delete(key);
  }).catch(() => {});
  return next;
}

/** Old one-file-per-tab slots (<kind>-<pane>.<ext> + .json) become docs. Idempotent. */
async function migrateUser(uid) {
  let names;
  try {
    names = await fsp.readdir(userDir(uid));
  } catch {
    return 0;
  }
  const slotFiles = names.filter((n) => /^(cell|word|slide|pdf)-[A-Za-z0-9]{1,8}\.json$/.test(n));
  if (!slotFiles.length) return 0;
  let moved = 0;
  await ensureUser(uid);
  await ensureDir(path.join(docsDir(uid), ".migrated"));
  for (const metaName of slotFiles) {
    const slot = metaName.slice(0, -5);
    const [kind, pane] = slot.split("-");
    const ext = SAMPLES[kind].fileType;
    const oldMeta = await readJson(path.join(userDir(uid), metaName));
    const oldFile = path.join(userDir(uid), `${slot}.${ext}`);
    const slots = await readSlots(uid);
    let haveFile = false;
    try {
      await fsp.access(oldFile);
      haveFile = true;
    } catch {}
    if (!slots[slot] && haveFile && oldMeta && oldMeta.saved && Number.isInteger(oldMeta.version)) {
      const id = newDocId();
      const st = await fsp.stat(oldFile);
      const now = new Date().toISOString();
      await fsp.copyFile(oldFile, docFile(uid, id, kind));
      await fsp.chmod(docFile(uid, id, kind), 0o600);
      await writeDoc(uid, {
        id,
        kind,
        name: `${SAMPLES[kind].label} ${pane}`,
        version: oldMeta.version,
        createdAt: oldMeta.updatedAt || now,
        updatedAt: oldMeta.updatedAt || now,
        size: st.size,
        ext,
        folder: OFFICE_FOLDER,
        legacySlot: slot,
        legacyKey: true,
      });
      slots[slot] = id;
      await writeAtomic(slotsPath(uid), JSON.stringify(slots));
      moved++;
      log(`migrated uid=${uid} slot=${slot} -> doc=${id} v${oldMeta.version}`);
    }
    // Keep the originals out of the way (never deleted).
    for (const n of [metaName, `${slot}.${ext}`, `${slot}.${ext}.prev`]) {
      try {
        await fsp.rename(path.join(userDir(uid), n), path.join(docsDir(uid), ".migrated", n));
      } catch {}
    }
  }
  return moved;
}
async function hasSlotFiles(uid) {
  try {
    return (await fsp.readdir(userDir(uid))).some((n) => /^(cell|word|slide|pdf)-[A-Za-z0-9]{1,8}\.json$/.test(n));
  } catch {
    return false;
  }
}
async function maybeMigrate(uid) {
  if (await hasSlotFiles(uid)) await withLock(uid, () => migrateUser(uid));
}
async function migrateAll() {
  let users = [];
  try {
    users = await fsp.readdir(STORE);
  } catch {
    return;
  }
  for (const uid of users) {
    if (!UID_RE.test(uid)) continue;
    try {
      await withLock(uid, () => migrateUser(uid));
    } catch (err) {
      log(`migration failed uid=${uid}: ${err && err.message ? err.message : err}`);
    }
  }
}
async function sweepPending(uid) {
  try {
    for (const n of await fsp.readdir(pendingDir(uid))) {
      const p = path.join(pendingDir(uid), n);
      const st = await fsp.stat(p);
      if (Date.now() - st.mtimeMs > PENDING_TTL_MS) await fsp.rm(p, { force: true });
    }
  } catch {}
}

function docKey(uid, id, version) {
  return `crok-${uid}-${id}-v${version}`;
}
/**
 * Next document version. That number is the OnlyOffice document key suffix.
 * save: status 2 and the stored bytes changed. The editor has released the key.
 * forcesave: status 6. The editor still holds the key, so the version stays
 *   even when the bytes change.
 * close: status 4. Nothing changed, so the version stays.
 * rewrite: bytes replaced outside an open editor (restore). Upload and copy
 *   mint a new id at version 0, which is already a new key.
 * keep: rename, move, folder rename, or a save whose bytes match the file.
 * There is no version-revert or conversion writer. A future one must use rewrite.
 */
function nextDocVersion(version, reason) {
  const v = Number.isInteger(version) && version >= 0 ? version : 0;
  if (reason === "save" || reason === "rewrite") return v + 1;
  return v;
}
function versionFromKey(key, prefixes) {
  for (const prefix of prefixes) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    if (/^\d{1,9}$/.test(rest)) return Number(rest);
  }
  return null;
}
function fileSig(uid, id, version, exp) {
  return b64url(hmac(FILE_KEY, `file2|${uid}|${id}|${version}|${exp}`));
}
function fileSigOk(uid, id, version, exp, sig) {
  return macOk([FILE_KEY, FILE_KEY_OLD], `file2|${uid}|${id}|${version}|${exp}`, sig);
}
// Blank templates for new documents. Served only by this signer with a short-lived
// signed URL (nginx refuses /crok/samples/ and /boss/samples/). The document server
// fetches through the public tunnel, so the URL is HMAC-signed instead of an IP allow list.
const SAMPLE_LABEL = "crok-office-sample-v1";
const SAMPLE_KEY = hmac(TICKET_SECRET, SAMPLE_LABEL);
const SAMPLE_DIR = String(process.env.CROK_OFFICE_SAMPLES || "/opt/crok-office-samples");
function sampleSig(kind, exp) {
  return b64url(hmac(SAMPLE_KEY, `sample1|${kind}|${exp}`));
}
function sampleUrl(kind) {
  const exp = Math.floor(Date.now() / 1000) + FILE_TTL;
  const qs = new URLSearchParams({ exp: String(exp), sig: sampleSig(kind, exp) });
  return `${ORIGIN}/crok/sample/${kind}.${SAMPLES[kind].fileType}?${qs}`;
}
async function serveSample(req, res, url) {
  const m = /^\/sample\/([a-z]+)\.([a-z]+)$/.exec(url.pathname);
  if (!m || !SAMPLES[m[1]] || SAMPLES[m[1]].fileType !== m[2]) return send(res, req, 404, { error: "not found" });
  const kind = m[1];
  const exp = Number(url.searchParams.get("exp") || 0);
  const sig = url.searchParams.get("sig") || "";
  if (!Number.isInteger(exp) || exp < Math.floor(Date.now() / 1000) || !macOk([SAMPLE_KEY], `sample1|${kind}|${exp}`, sig)) {
    return send(res, req, 403, { error: "forbidden" });
  }
  const p = path.join(SAMPLE_DIR, `new.${SAMPLES[kind].fileType}`);
  let st;
  try {
    st = await fsp.stat(p);
  } catch {
    return send(res, req, 404, { error: "not found" });
  }
  res.writeHead(200, {
    "content-type": MIME[SAMPLES[kind].fileType],
    "content-length": String(st.size),
    "cache-control": "no-store",
  });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(p).pipe(res);
}
function callbackSig(uid, id, kind) {
  return b64url(hmac(CALLBACK_KEY, `cb2|${uid}|${id}|${kind}`));
}
function callbackSigOk(uid, id, kind, sig) {
  return macOk([CALLBACK_KEY, CALLBACK_KEY_OLD], `cb2|${uid}|${id}|${kind}`, sig);
}
function legacyCallbackSig(uid, kind, pane) {
  return b64url(hmac(CALLBACK_KEY, `cb|${uid}|${kind}|${pane}`));
}
function legacyCallbackSigOk(uid, kind, pane, sig) {
  return macOk([CALLBACK_KEY, CALLBACK_KEY_OLD], `cb|${uid}|${kind}|${pane}`, sig);
}
// ---------- http ----------
function cors(req) {
  const origin = String(req.headers.origin || "");
  return originAllowed(origin) ? origin : "https://crok.us.com";
}
function send(res, req, status, body) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json",
    "access-control-allow-origin": cors(req),
    "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
    "access-control-allow-headers": "content-type,authorization,x-chunk-sha256",
    "access-control-max-age": "600",
    "cache-control": "no-store",
    vary: "Origin",
  });
  res.end(payload);
}
function log(line) {
  process.stdout.write(`${new Date().toISOString()} ${line}\n`);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
/** Raw body up to max bytes; null when larger. */
function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let over = false;
    req.on("data", (c) => {
      if (over) return;
      size += c.length;
      if (size > max) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    let ended = false;
    req.on("end", () => {
      ended = true;
      resolve(over ? null : Buffer.concat(chunks));
    });
    req.on("error", reject);
    // A browser that drops mid-chunk: nothing is written; the client resumes from the last good offset.
    req.on("close", () => {
      if (!ended) reject(new Error("upload connection closed mid-chunk"));
    });
  });
}
async function readJsonBody(req) {
  const raw = await readBody(req);
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function editorConfig(uid, kind, doc, url) {
  const sample = SAMPLES[kind];
  const cb = new URLSearchParams({ u: uid, d: doc.id, k: kind, s: callbackSig(uid, doc.id, kind) });
  const config = {
    documentType: sample.documentType,
    type: "desktop",
    width: "100%",
    height: "100%",
    document: {
      fileType: sample.fileType,
      key: docKey(uid, doc.id, doc.version),
      title: `${doc.name}.${sample.fileType}`,
      url,
      permissions: { edit: true, download: true, print: true, review: false },
    },
    editorConfig: {
      mode: "edit",
      lang: "en",
      callbackUrl: `${ORIGIN}/crok/callback?${cb}`,
      user: { id: uid, name: uid },
      customization: { autosave: true, forcesave: true, features: { featuresTips: false } },
    },
  };
  config.token = signJwt(config, jwtSecret());
  return config;
}

/** Open an existing doc, a pending "new" doc, or create a pending one. */
async function session(uid, kind, pane, docParam, nameParam) {
  await maybeMigrate(uid);
  let doc = null;
  let pending = null;
  if (docParam === "slot" || docParam === "") {
    const slots = await readSlots(uid);
    const id = slots[`${kind}-${pane}`];
    if (id) doc = await readDoc(uid, id);
    if (doc && doc.kind !== kind) doc = null;
    if (!doc && docParam === "slot") return { status: 404, body: { error: "no document in this tab" } };
  } else if (docParam !== "new") {
    if (!DOC_RE.test(docParam)) return { status: 400, body: { error: "bad doc" } };
    doc = await readDoc(uid, docParam);
    if (!doc) pending = await readPending(uid, docParam);
    if ((!doc && !pending) || (doc && doc.kind !== kind) || (pending && pending.kind !== kind)) {
      return { status: 404, body: { error: "document not found" } };
    }
  }
  if (doc) {
    const exp = Math.floor(Date.now() / 1000) + FILE_TTL;
    const qs = new URLSearchParams({ v: String(doc.version), exp: String(exp), sig: fileSig(uid, doc.id, doc.version, exp) });
    const url = `${ORIGIN}/crok/file/${encodeURIComponent(uid)}/${doc.id}?${qs}`;
    return { status: 200, body: { ...editorConfig(uid, kind, doc, url), crokDoc: publicDoc(doc, { saved: true }) } };
  }
  if (!pending) {
    await ensureUser(uid);
    await ensureDir(pendingDir(uid));
    await sweepPending(uid);
    const name = cleanName(nameParam) || (await defaultName(uid, kind));
    pending = { id: newDocId(), kind, name, version: 0, folder: OFFICE_FOLDER, createdAt: new Date().toISOString() };
    // An old client (no doc param) still thinks in slots: remember which slot this fills.
    if (docParam === "") pending.slot = `${kind}-${pane}`;
    await writeAtomic(pendingPath(uid, pending.id), JSON.stringify(pending));
  }
  const p = { ...pending, version: 0 };
  return {
    status: 200,
    body: { ...editorConfig(uid, kind, p, sampleUrl(kind)), crokDoc: publicDoc({ ...p, updatedAt: p.createdAt }, { saved: false }) },
  };
}

async function serveFile(req, res, url) {
  const m = /^\/file\/([^/]+)\/([a-f0-9]{16})$/.exec(url.pathname);
  if (!m) return send(res, req, 404, { error: "not found" });
  const uid = decodeURIComponent(m[1]);
  const id = m[2];
  const v = url.searchParams.get("v") || "";
  const exp = Number(url.searchParams.get("exp") || 0);
  const sig = url.searchParams.get("sig") || "";
  if (!UID_RE.test(uid) || !/^\d{1,9}$/.test(v) || !Number.isInteger(exp)) return send(res, req, 403, { error: "forbidden" });
  if (!fileSigOk(uid, id, Number(v), exp, sig) || exp < Math.floor(Date.now() / 1000)) {
    return send(res, req, 403, { error: "forbidden" });
  }
  const doc = await readDoc(uid, id);
  if (!doc || !SAMPLES[doc.kind]) return send(res, req, 404, { error: "not found" });
  const p = docFile(uid, id, doc.kind);
  let st;
  try {
    st = await fsp.stat(p);
  } catch {
    return send(res, req, 404, { error: "not found" });
  }
  res.writeHead(200, {
    "content-type": MIME[SAMPLES[doc.kind].fileType],
    "content-length": String(st.size),
    "cache-control": "no-store",
  });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(p).pipe(res);
}

/** Fetch the DS result. Prefer the container directly (no Cloudflare hairpin). */
async function fetchResult(raw) {
  if (officeTest && officeTest.fetchResult) return officeTest.fetchResult(raw);
  const u = new URL(raw);
  if (u.host !== new URL(ORIGIN).host || !u.pathname.startsWith("/cache/files/") || u.username || u.password) {
    throw new Error("result url not from office host");
  }
  const tries = [
    { url: DS_LOCAL + u.pathname + u.search, headers: { host: u.host, "x-forwarded-proto": "https" } },
    { url: u.toString(), headers: {} },
  ];
  let lastErr = null;
  for (const t of tries) {
    try {
      const r = await fetch(t.url, { headers: t.headers, redirect: "error", signal: AbortSignal.timeout(60_000) });
      if (!r.ok) throw new Error(`download ${r.status}`);
      const len = Number(r.headers.get("content-length") || 0);
      if (len > MAX_FILE) throw new Error("file too large");
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length || buf.length > MAX_FILE) throw new Error("bad size");
      return buf;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("download failed");
}

/** Ask the document server to save an open doc now (status 6 follows). */
async function commandForcesave(key) {
  const body = { c: "forcesave", key };
  const secret = jwtSecret();
  const payload = { ...body, token: signJwt(body, secret) };
  const r = await fetch(`${DS_LOCAL}/coauthoring/CommandService.ashx`, {
    method: "POST",
    headers: {
      host: new URL(ORIGIN).host,
      "x-forwarded-proto": "https",
      "content-type": "application/json",
      authorization: `Bearer ${signJwt({ payload: body }, secret)}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });
  const j = await r.json().catch(() => ({}));
  return Number(j.error ?? -1);
}

/** Save a DS result into a doc. Caller holds the user lock. */
async function storeResult(uid, kind, id, keyVersion, data, status, legacy) {
  let doc = await readDoc(uid, id);
  let pending = null;
  if (!doc) {
    pending = await readPending(uid, id);
    if (!pending) {
      const inTrash = await readJson(path.join(trashDir(uid), `${id}.json`));
      return { skipped: inTrash ? "deleted" : "unknown doc" };
    }
    if (keyVersion !== 0 || pending.kind !== kind) return { skipped: "stale" };
  } else {
    if (doc.kind !== kind) return { skipped: "kind mismatch" };
    if (keyVersion !== doc.version) return { skipped: `stale key v${keyVersion}, current v${doc.version}` };
    if (legacy && !doc.legacyKey) return { skipped: "legacy key retired" };
  }
  const ft = String(data.filetype || SAMPLES[kind].fileType).toLowerCase();
  if (ft !== SAMPLES[kind].fileType) throw new Error(`unexpected filetype ${ft}`);
  const bytes = await fetchResult(String(data.url || ""));
  const scanned = await scanClient().scanBuffer(bytes, process.env, officeScanDeadline(bytes.length), `office.${ft}`);
  if (!scanned || scanned.result !== "clean") {
    throw new Error((scanned && scanned.detail) || "Virus scanner unavailable. The file was not saved.");
  }
  await ensureUser(uid);
  const target = docFile(uid, id, kind);
  let previous = null;
  try {
    previous = await fsp.readFile(target);
  } catch {
    previous = null;
  }
  const changed = !previous || previous.length !== bytes.length || !previous.equals(bytes);
  try {
    await fsp.copyFile(target, `${target}.prev`);
    await fsp.chmod(`${target}.prev`, 0o600);
  } catch {}
  await writeAtomic(target, bytes);
  const now = new Date().toISOString();
  const base = doc || {
    id,
    kind,
    name: pending.name,
    ext: SAMPLES[kind].fileType,
    folder: typeof pending.folder === "string" ? pending.folder : OFFICE_FOLDER,
    version: 0,
    createdAt: pending.createdAt || now,
  };
  // Keep everything the file already had (folder, ext, legacy slot); the old
  // sha256 no longer matches and the legacy key only survives a legacy forcesave.
  // Status 6 keeps the version: the open editor still holds that key.
  const reason = status === 6 ? "forcesave" : status === 2 && changed ? "save" : "keep";
  const next = { ...base, version: nextDocVersion(base.version, reason), updatedAt: now, size: bytes.length };
  delete next.sha256;
  delete next.legacyKey;
  if (legacy && status === 6 && base.legacyKey) next.legacyKey = true;
  await writeDoc(uid, next);
  if (pending) await addFolder(uid, folderOf(next));
  if (pending) {
    await fsp.rm(pendingPath(uid, id), { force: true });
    if (pending.slot) {
      const slots = await readSlots(uid);
      if (!slots[pending.slot]) {
        slots[pending.slot] = id;
        await writeAtomic(slotsPath(uid), JSON.stringify(slots));
      }
    }
  }
  return { bytes: bytes.length, doc: next };
}

async function callback(req, res, url) {
  const uid = url.searchParams.get("u") || "";
  const kind = kindOf(url.searchParams.get("k"));
  const s = url.searchParams.get("s") || "";
  let id = url.searchParams.get("d") || "";
  let legacy = false;
  let pane = null;
  if (!UID_RE.test(uid) || !kind) {
    log(`callback rejected: bad callback signature`);
    return send(res, req, 403, { error: 1 });
  }
  if (id) {
    if (!DOC_RE.test(id) || !callbackSigOk(uid, id, kind, s)) {
      log(`callback rejected: bad callback signature`);
      return send(res, req, 403, { error: 1 });
    }
  } else {
    // Editors opened before the document model: u, k, p (pane) + old signature.
    pane = paneOf(url.searchParams.get("p"));
    if (!pane || !legacyCallbackSigOk(uid, kind, pane, s)) {
      log(`callback rejected: bad callback signature`);
      return send(res, req, 403, { error: 1 });
    }
    legacy = true;
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return send(res, req, 413, { error: 1 });
  }
  const auth = String(req.headers.authorization || "");
  const token = body && typeof body.token === "string" ? body.token : auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const verified = token ? verifyJwt(token, jwtSecret()) : null;
  if (!verified) {
    log(`callback rejected: missing or invalid JWT uid=${uid} kind=${kind}`);
    return send(res, req, 403, { error: 1 });
  }
  // Header tokens wrap the body as { payload: {...} }; body tokens are the body.
  const data = verified.payload && typeof verified.payload === "object" ? verified.payload : verified;
  const status = Number(data.status);
  const key = String(data.key || "");
  // crok- keys are current. boss- keys are still accepted for editors opened
  // before this release. Remove the boss- prefixes after the next release.
  const prefixes = legacy
    ? [`crok-${uid}-${kind}-${pane}-v`, `boss-${uid}-${kind}-${pane}-v`]
    : [`crok-${uid}-${id}-v`, `boss-${uid}-${id}-v`];
  const keyVersion = versionFromKey(key, prefixes);
  if (keyVersion == null) {
    log(`callback rejected: key mismatch uid=${uid} kind=${kind} status=${status}`);
    return send(res, req, 403, { error: 1 });
  }

  return withLock(uid, async () => {
    if (legacy) {
      await migrateUser(uid);
      id = (await readSlots(uid))[`${kind}-${pane}`] || "";
      if (!id) {
        log(`legacy callback with no migrated doc uid=${uid} slot=${kind}-${pane} status=${status}`);
        return send(res, req, 200, { error: 0 });
      }
    }
    const tag = `uid=${uid} doc=${id} kind=${kind} status=${status}`;
    if (status === 2 || status === 6) {
      try {
        const r = await storeResult(uid, kind, id, keyVersion, data, status, legacy);
        if (r.skipped) {
          log(`save skipped (${r.skipped}) ${tag}`);
          return send(res, req, 200, { error: 0 });
        }
        log(`saved ${tag} bytes=${r.bytes} version=v${r.doc.version}`);
        await audit(uid, uid, status === 2 ? "office-save" : "office-forcesave", r.doc, { version: r.doc.version });
        return send(res, req, 200, { error: 0 });
      } catch (err) {
        log(`save FAILED ${tag}: ${err && err.message ? err.message : err}`);
        return send(res, req, 200, { error: 1 });
      }
    }
    if (status === 4) {
      // Closed with no changes. The stored bytes and the document key stay.
      // Drop a "new" doc that was never saved; it has no stored file.
      try {
        const doc = await readDoc(uid, id);
        if (!doc && keyVersion === 0 && (await readPending(uid, id))) {
          await fsp.rm(pendingPath(uid, id), { force: true });
          log(`closed unsaved new doc ${tag}`);
        } else {
          log(`closed ${tag} version=v${doc ? doc.version : keyVersion}`);
        }
      } catch (err) {
        log(`status4 update failed ${tag}: ${err && err.message ? err.message : err}`);
      }
      return send(res, req, 200, { error: 0 });
    }
    if (status === 3 || status === 7) log(`document server reported save error ${tag}`);
    return send(res, req, 200, { error: 0 });
  });
}

// ---------- trash ----------
/** Move a saved file (and its previous version) to the trash. Caller holds the lock. */
async function trashDoc(uid, doc, actor) {
  await ensureDir(trashDir(uid));
  const blob = blobName(doc);
  for (const n of [blob, `${blob}.prev`]) {
    try {
      await fsp.rename(path.join(docsDir(uid), n), path.join(trashDir(uid), n));
    } catch {}
  }
  const deletedAt = new Date().toISOString();
  await writeAtomic(path.join(trashDir(uid), `${doc.id}.json`), JSON.stringify({ ...doc, deletedAt }));
  await fsp.rm(docMetaPath(uid, doc.id), { force: true });
  const slots = await readSlots(uid);
  let changed = false;
  for (const k of Object.keys(slots)) if (slots[k] === doc.id) { delete slots[k]; changed = true; }
  if (changed) await writeAtomic(slotsPath(uid), JSON.stringify(slots));
  await audit(uid, actor, "delete", doc);
  log(`deleted (to trash) uid=${uid} doc=${doc.id}`);
}
async function restoreDoc(uid, t, actor) {
  const blob = blobName(t);
  const folder = folderOf(t);
  const name = await uniqueName(uid, folder, t.name, extOf(t), t.id);
  for (const n of [blob, `${blob}.prev`]) {
    try {
      await fsp.rename(path.join(trashDir(uid), n), path.join(docsDir(uid), n));
    } catch {}
  }
  const next = { ...t, name, folder, version: nextDocVersion(t.version, "rewrite"), updatedAt: new Date().toISOString() };
  delete next.deletedAt;
  await writeDoc(uid, next);
  await fsp.rm(path.join(trashDir(uid), `${t.id}.json`), { force: true });
  await addFolder(uid, folder);
  await audit(uid, actor, "restore", next);
  return next;
}
const PURGE_NONCE_RE = /^[a-f0-9]{32}$/;

/** Same check as scripts/cubby-purge-permit.cjs. Kept in this file so the signer stays one script. */
function purgePermitOk(permit, uid, id, secret, now = Date.now()) {
  if (!secret || String(secret).length < 32) return { ok: false };
  const parts = String(permit || "").split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false };
  const expected = crypto.createHmac("sha256", secret).update(`crok-cubby-purge.v1.${parts[0]}`).digest("base64url");
  const got = Buffer.from(parts[1]);
  const want = Buffer.from(expected);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return { ok: false };
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  } catch {
    return { ok: false };
  }
  if (!payload || payload.uid !== uid || payload.id !== id) return { ok: false };
  if (!PURGE_NONCE_RE.test(String(payload.nonce || ""))) return { ok: false };
  const exp = Number(payload.exp);
  const sec = Math.floor(now / 1000);
  if (!Number.isFinite(exp) || exp < sec - 5 || exp > sec + 180) return { ok: false };
  return { ok: true, nonce: String(payload.nonce) };
}

async function rememberPurgePermit(uid, nonce) {
  if (!PURGE_NONCE_RE.test(String(nonce || ""))) return false;
  const dir = path.join(userDir(uid), "purge-used");
  await ensureDir(dir);
  try {
    await fsp.writeFile(path.join(dir, nonce), String(Date.now()), { flag: "wx", mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}
async function purgeTrashed(uid, t, actor) {
  const blob = blobName(t);
  for (const n of [blob, `${blob}.prev`, `${t.id}.json`]) await fsp.rm(path.join(trashDir(uid), n), { force: true });
  await audit(uid, actor, "purge", t);
}

async function docsApi(req, res, url, uid) {
  const m = /^\/docs(?:\/([a-f0-9]{16})(?:\/(rename|delete|forcesave))?)?$/.exec(url.pathname);
  if (!m) return send(res, req, 404, { error: "not found" });
  const [, id, action] = m;
  if (!id) {
    if (req.method !== "GET") return send(res, req, 405, { error: "method" });
    const kind = kindOf(url.searchParams.get("kind"));
    if (url.searchParams.get("kind") && !kind) return send(res, req, 400, { error: "bad kind" });
    await maybeMigrate(uid);
    return send(res, req, 200, { docs: (await listDocs(uid, kind)).filter((d) => SAMPLES[d.kind]).map((d) => publicDoc(d)) });
  }
  if (!action) {
    if (req.method !== "GET") return send(res, req, 405, { error: "method" });
    const doc = await readDoc(uid, id);
    if (doc) return send(res, req, 200, { doc: publicDoc(doc, { saved: true }) });
    const p = await readPending(uid, id);
    if (p) return send(res, req, 200, { doc: publicDoc({ ...p, updatedAt: p.createdAt }, { saved: false, pending: true }) });
    return send(res, req, 404, { error: "document not found" });
  }
  if (req.method !== "POST") return send(res, req, 405, { error: "method" });
  if (action === "rename") {
    const body = await readJsonBody(req);
    const name = cleanName(body.name);
    if (!name) return send(res, req, 400, { error: "name required" });
    return withLock(uid, async () => {
      const doc = await readDoc(uid, id);
      if (doc) {
        await writeDoc(uid, { ...doc, name });
        await audit(uid, uid, "rename", { ...doc, name }, { from: displayName(doc) });
        log(`renamed uid=${uid} doc=${id}`);
        return send(res, req, 200, { doc: publicDoc({ ...doc, name }, { saved: true }) });
      }
      const p = await readPending(uid, id);
      if (p) {
        await writeAtomic(pendingPath(uid, id), JSON.stringify({ ...p, name }));
        return send(res, req, 200, { doc: publicDoc({ ...p, name, updatedAt: p.createdAt }, { saved: false, pending: true }) });
      }
      return send(res, req, 404, { error: "document not found" });
    });
  }
  if (action === "delete") {
    return withLock(uid, async () => {
      const doc = await readDoc(uid, id);
      if (doc) {
        await trashDoc(uid, doc, uid);
        return send(res, req, 200, { ok: true });
      }
      if (await readPending(uid, id)) {
        await fsp.rm(pendingPath(uid, id), { force: true });
        return send(res, req, 200, { ok: true });
      }
      return send(res, req, 404, { error: "document not found" });
    });
  }
  // forcesave
  const doc = await readDoc(uid, id);
  const p = doc ? null : await readPending(uid, id);
  if ((!doc && !p) || (doc && !SAMPLES[doc.kind])) return send(res, req, 404, { error: "document not found" });
  try {
    const code = await commandForcesave(docKey(uid, id, doc ? doc.version : 0));
    // 0 = save started, 4 = nothing changed since last save, 1 = not open.
    return send(res, req, 200, { ok: code === 0 || code === 4, code });
  } catch (err) {
    log(`forcesave failed uid=${uid} doc=${id}: ${err && err.message ? err.message : err}`);
    return send(res, req, 200, { ok: false, code: -1 });
  }
}

// ---------- uploads ----------
const uploadMeta = (uid, u) => path.join(uploadsDir(uid), `${u}.json`);
const uploadPart = (uid, u) => path.join(uploadsDir(uid), `${u}.part`);
const publicUpload = (u) => ({ id: u.id, name: u.name, ext: u.ext, folder: u.folder, size: u.size, received: u.received, chunkSize: CHUNK, createdAt: u.createdAt, updatedAt: u.updatedAt });
async function readUpload(uid, u) {
  if (!DOC_RE.test(u)) return null;
  const x = await readJson(uploadMeta(uid, u));
  return x && x.id === u && Number.isInteger(x.size) && Number.isInteger(x.received) ? x : null;
}
async function dropUpload(uid, u) {
  await fsp.rm(uploadPart(uid, u), { force: true });
  await fsp.rm(uploadMeta(uid, u), { force: true });
}
function sha256File(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(p).on("data", (c) => h.update(c)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
  });
}
async function startUpload(uid, body) {
  const { name, ext } = splitName(body.name);
  const folder = cleanFolder(body.folder);
  const size = Number(body.size);
  if (!name) return { status: 400, body: { error: "file name required" } };
  if (folder === null) return { status: 400, body: { error: "bad folder" } };
  if (!Number.isInteger(size) || size < 0) return { status: 400, body: { error: "bad size" } };
  if (size > MAX_UPLOAD) return { status: 413, body: { error: "This file is over the 2 GB limit.", maxFile: MAX_UPLOAD } };
  return withLock(uid, async () => {
    await ensureUser(uid);
    const u = await usage(uid);
    if (u.used + size > u.quota) {
      return { status: 413, body: { error: "Not enough room in My Files.", over: "quota", used: u.used, quota: u.quota } };
    }
    await ensureDir(uploadsDir(uid));
    const now = new Date().toISOString();
    const rec = { id: newDocId(), name, ext, folder, size, received: 0, createdAt: now, updatedAt: now };
    await fsp.writeFile(uploadPart(uid, rec.id), Buffer.alloc(0), { mode: 0o600 });
    await writeAtomic(uploadMeta(uid, rec.id), JSON.stringify(rec));
    return { status: 200, body: { upload: publicUpload(rec) } };
  });
}
async function putChunk(req, uid, u, url) {
  const offset = Number(url.searchParams.get("offset"));
  const want = String(req.headers["x-chunk-sha256"] || "").toLowerCase();
  const len = Number(req.headers["content-length"] || -1);
  if (!Number.isInteger(offset) || offset < 0) return { status: 400, body: { error: "bad offset" } };
  if (!/^[a-f0-9]{64}$/.test(want)) return { status: 400, body: { error: "x-chunk-sha256 required" } };
  if (len > CHUNK) return { status: 413, body: { error: "chunk too large", chunkSize: CHUNK } };
  const data = await readRaw(req, CHUNK);
  if (!data) return { status: 413, body: { error: "chunk too large", chunkSize: CHUNK } };
  return withLock(`up:${uid}:${u}`, async () => {
    const rec = await readUpload(uid, u);
    if (!rec) return { status: 404, body: { error: "upload not found" } };
    // A retried chunk the server already has: acknowledge without writing.
    if (offset < rec.received && offset + data.length <= rec.received) return { status: 200, body: { upload: publicUpload(rec) } };
    if (offset !== rec.received) return { status: 409, body: { error: "offset mismatch", received: rec.received } };
    if (offset + data.length > rec.size) return { status: 400, body: { error: "past end of file" } };
    if (data.length !== CHUNK && offset + data.length !== rec.size) return { status: 400, body: { error: "short chunk", chunkSize: CHUNK } };
    if (!data.length) return { status: 400, body: { error: "empty chunk" } };
    const got = crypto.createHash("sha256").update(data).digest("hex");
    if (got !== want) return { status: 422, body: { error: "chunk checksum mismatch", received: rec.received } };
    const fh = await fsp.open(uploadPart(uid, u), "r+");
    try {
      await fh.truncate(offset);
      await fh.write(data, 0, data.length, offset);
      await fh.sync();
    } finally {
      await fh.close();
    }
    const next = { ...rec, received: offset + data.length, updatedAt: new Date().toISOString() };
    await writeAtomic(uploadMeta(uid, u), JSON.stringify(next));
    return { status: 200, body: { upload: publicUpload(next) } };
  });
}
async function completeUpload(uid, u, body) {
  return withLock(`up:${uid}:${u}`, () =>
    withLock(uid, async () => {
      const rec = await readUpload(uid, u);
      if (!rec) return { status: 404, body: { error: "upload not found" } };
      if (rec.received !== rec.size) return { status: 409, body: { error: "upload incomplete", received: rec.received, size: rec.size } };
      const part = uploadPart(uid, u);
      const st = await fsp.stat(part);
      if (st.size !== rec.size) return { status: 409, body: { error: "upload incomplete", received: st.size, size: rec.size } };
      const sha256 = await sha256File(part);
      const want = String(body.sha256 || "").toLowerCase();
      if (want && want !== sha256) {
        await dropUpload(uid, u);
        await audit(uid, uid, "upload-rejected", null, { name: rec.ext ? `${rec.name}.${rec.ext}` : rec.name, reason: "sha256 mismatch" });
        return { status: 422, body: { error: "file checksum mismatch; upload discarded" } };
      }
      const scanned = await scanClient().scanFile(part, process.env, officeScanDeadline(rec.size));
      if (!scanned || scanned.result !== "clean") {
        await dropUpload(uid, u);
        const detail = (scanned && scanned.detail) || "Virus scanner unavailable. The file was not saved.";
        await audit(uid, uid, "upload-rejected", null, {
          name: rec.ext ? `${rec.name}.${rec.ext}` : rec.name,
          reason: scanned && scanned.result ? scanned.result : "unavailable",
        });
        return { status: 422, body: { error: detail } };
      }
      const kind = kindForExt(rec.ext);
      const now = new Date().toISOString();
      const doc = { id: newDocId(), kind, name: rec.name, ext: rec.ext, folder: rec.folder, version: 0, size: rec.size, sha256, createdAt: now, updatedAt: now };
      while (await exists(docMetaPath(uid, doc.id))) doc.id = newDocId();
      doc.name = await uniqueName(uid, doc.folder, doc.name, doc.ext);
      await fsp.rename(part, path.join(docsDir(uid), blobName(doc)));
      await writeDoc(uid, doc);
      await fsp.rm(uploadMeta(uid, u), { force: true });
      await addFolder(uid, doc.folder);
      await audit(uid, uid, "upload", doc);
      log(`uploaded uid=${uid} doc=${doc.id} bytes=${doc.size}`);
      return { status: 200, body: { file: publicDoc(doc) } };
    }),
  );
}

// ---------- signed download / preview links ----------
function linkSig(uid, id, mode, exp) {
  return b64url(hmac(FILE_KEY, `dl1|${uid}|${id}|${mode}|${exp}`));
}
function linkSigOk(uid, id, mode, exp, sig) {
  return macOk([FILE_KEY, FILE_KEY_OLD], `dl1|${uid}|${id}|${mode}|${exp}`, sig);
}
function fileLink(uid, doc, wantInline) {
  const mode = wantInline && INLINE_OK.has(extOf(doc)) ? "i" : "a";
  const exp = Math.floor(Date.now() / 1000) + LINK_TTL;
  const qs = new URLSearchParams({ m: mode, exp: String(exp), sig: linkSig(uid, doc.id, mode, exp) });
  return { url: `${ORIGIN}/crok/cubby/get/${encodeURIComponent(uid)}/${doc.id}/${encodeURIComponent(displayName(doc))}?${qs}`, expiresAt: exp, inline: mode === "i" };
}
function contentDisposition(kind, name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
async function serveLink(req, res, url) {
  const m = /^\/cubby\/get\/([^/]+)\/([a-f0-9]{16})(?:\/[^/]*)?$/.exec(url.pathname);
  if (!m) return send(res, req, 404, { error: "not found" });
  const uid = decodeURIComponent(m[1]);
  const id = m[2];
  const mode = url.searchParams.get("m") || "";
  const exp = Number(url.searchParams.get("exp") || 0);
  const sig = url.searchParams.get("sig") || "";
  if (!UID_RE.test(uid) || (mode !== "i" && mode !== "a") || !Number.isInteger(exp)) return send(res, req, 403, { error: "forbidden" });
  if (!linkSigOk(uid, id, mode, exp, sig) || exp < Math.floor(Date.now() / 1000)) return send(res, req, 403, { error: "This link has expired. Open the file again from My Files." });
  const doc = await readDoc(uid, id);
  if (!doc) return send(res, req, 404, { error: "not found" });
  const p = path.join(docsDir(uid), blobName(doc));
  let st;
  try {
    st = await fsp.stat(p);
  } catch {
    return send(res, req, 404, { error: "not found" });
  }
  const ext = extOf(doc);
  const inline = mode === "i" && INLINE_OK.has(ext);
  const headers = {
    "content-type": inline || ext !== "txt" ? mimeOf(ext) : "text/plain; charset=utf-8",
    "content-disposition": contentDisposition(inline ? "inline" : "attachment", displayName(doc)),
    "accept-ranges": "bytes",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
  if (ext === "txt") headers["content-type"] = "text/plain; charset=utf-8";
  // Nothing served from here may run script; PDFs need the browser viewer, so no sandbox there.
  if (ext !== "pdf") headers["content-security-policy"] = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox";
  let start = 0;
  let end = st.size - 1;
  let status = 200;
  const range = String(req.headers.range || "");
  const rm = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (rm && st.size > 0 && (rm[1] || rm[2])) {
    if (rm[1]) {
      start = Number(rm[1]);
      end = rm[2] ? Math.min(Number(rm[2]), st.size - 1) : st.size - 1;
    } else {
      start = Math.max(0, st.size - Number(rm[2]));
    }
    if (start > end || start >= st.size) {
      res.writeHead(416, { "content-range": `bytes */${st.size}` });
      return res.end();
    }
    status = 206;
    headers["content-range"] = `bytes ${start}-${end}/${st.size}`;
  }
  headers["content-length"] = String(st.size ? end - start + 1 : 0);
  res.writeHead(status, headers);
  if (req.method === "HEAD" || !st.size) return res.end();
  fs.createReadStream(p, { start, end }).pipe(res);
}

// ---------- folders ----------
async function folderOp(uid, op, body) {
  return withLock(uid, async () => {
    await ensureUser(uid);
    if (op === "create") {
      const f = cleanFolder(body.path);
      if (!f) return { status: 400, body: { error: "folder name required" } };
      await addFolder(uid, f);
      await audit(uid, uid, "folder-create", null, { folder: f });
      return { status: 200, body: { folder: f } };
    }
    if (op === "rename") {
      const from = cleanFolder(body.from);
      const to = cleanFolder(body.to);
      if (!from || !to) return { status: 400, body: { error: "folder name required" } };
      if (inFolder(to, from)) return { status: 400, body: { error: "a folder cannot move inside itself" } };
      if (lockedFolder(from)) return { status: 400, body: { error: `${from} is a fixed folder. It keeps its name.` } };
      let moved = 0;
      for (const d of await listDocs(uid)) {
        const f = folderOf(d);
        if (!inFolder(f, from)) continue;
        const nf = to + f.slice(from.length);
        const name = await uniqueName(uid, nf, d.name, extOf(d), d.id);
        await writeDoc(uid, { ...d, folder: nf, name });
        moved++;
      }
      const list = (await readFolders(uid)).map((f) => (inFolder(f, from) ? to + f.slice(from.length) : f));
      await writeFolders(uid, [...list, to]);
      await audit(uid, uid, "folder-rename", null, { folder: to, from, files: moved });
      return { status: 200, body: { folder: to, moved } };
    }
    // delete: files inside go to the trash (restorable for 30 days)
    const f = cleanFolder(body.path);
    if (!f) return { status: 400, body: { error: "folder name required" } };
    if (lockedFolder(f)) return { status: 400, body: { error: `${f} is a fixed folder. It stays.` } };
    const heldLocked = MY_FILES_LOCKED.find((x) => inFolder(x, f) && x !== f);
    if (heldLocked) return { status: 400, body: { error: `${f} holds the fixed folder ${heldLocked}, so it stays.` } };
    let trashed = 0;
    for (const d of await listDocs(uid)) {
      if (!inFolder(folderOf(d), f)) continue;
      await trashDoc(uid, d, uid);
      trashed++;
    }
    await writeFolders(uid, (await readFolders(uid)).filter((x) => !inFolder(x, f)));
    await audit(uid, uid, "folder-delete", null, { folder: f, files: trashed });
    return { status: 200, body: { trashed } };
  });
}

// ---------- admin: transfer a removed user's cubby to the owner ----------
async function transferCubby(actor, from, to, label) {
  const first = from < to ? from : to;
  const second = from < to ? to : from;
  return withLock(first, () =>
    withLock(second, async () => {
      if (!(await exists(userDir(from)))) {
        await adminAudit({ actor, action: "transfer", from, to, files: 0, trash: 0, note: "no cubby" });
        return { files: 0, trash: 0 };
      }
      await maybeMigrateLocked(from);
      await ensureUser(to);
      const root = `Transferred/${cleanName(label, 60) || from}`;
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      let files = 0;
      let trash = 0;
      let bytes = 0;
      for (const [list, srcDir, dstDir] of [
        [await listDocs(from), docsDir(from), docsDir(to)],
        [await listTrash(from), trashDir(from), trashDir(to)],
      ]) {
        await ensureDir(dstDir);
        for (const d of list) {
          let id = d.id;
          while ((await exists(docMetaPath(to, id))) || (await exists(path.join(trashDir(to), `${id}.json`)))) id = newDocId();
          const folder = folderOf(d) ? `${root}/${folderOf(d)}` : root;
          const next = { ...d, id, folder, transferredFrom: from, transferredAt: new Date().toISOString() };
          delete next.legacySlot;
          delete next.legacyKey;
          const inTrash = srcDir === trashDir(from);
          if (!inTrash) next.name = await uniqueName(to, folder, d.name, extOf(d));
          for (const sfx of ["", ".prev"]) {
            try {
              await fsp.rename(path.join(srcDir, blobName(d) + sfx), path.join(dstDir, blobName(next) + sfx));
            } catch {}
          }
          await writeAtomic(path.join(dstDir, `${id}.json`), JSON.stringify(next));
          await fsp.rm(path.join(srcDir, `${d.id}.json`), { force: true });
          bytes += d.size || 0;
          if (inTrash) trash++;
          else files++;
        }
      }
      await addFolder(to, root);
      // Whatever is left (unsaved new docs, unfinished uploads, old tab files,
      // the audit log) is kept out of the way, never served.
      await audit(from, actor, "transfer-out", null, { to, files, trash, bytes });
      await ensureDir(path.join(STORE, ".transferred"));
      await fsp.rename(userDir(from), path.join(STORE, ".transferred", `${from}-${stamp}`));
      await audit(to, actor, "transfer-in", null, { from, folder: root, files, trash, bytes });
      await adminAudit({ actor, action: "transfer", from, to, folder: root, files, trash, bytes });
      log(`transferred cubby ${from} -> ${to} files=${files} trash=${trash}`);
      return { files, trash, bytes, folder: root };
    }),
  );
}
async function maybeMigrateLocked(uid) {
  if (await hasSlotFiles(uid)) await migrateUser(uid);
}

// ---------- daily purge ----------
async function purgeAll(nowMs) {
  let users = [];
  try {
    users = await fsp.readdir(STORE);
  } catch {
    return { purged: 0 };
  }
  let purged = 0;
  let uploads = 0;
  for (const uid of users) {
    if (!UID_RE.test(uid)) continue;
    await withLock(uid, async () => {
      for (const t of await listTrash(uid)) {
        const at = Date.parse(t.deletedAt || "");
        if (Number.isFinite(at) && nowMs - at > TRASH_DAYS * 86400_000) {
          await purgeTrashed(uid, t, "system");
          purged++;
        }
      }
      for (const u of await listUploads(uid)) {
        if (nowMs - Date.parse(u.updatedAt || u.createdAt || 0) > UPLOAD_TTL_MS) {
          await dropUpload(uid, u.id);
          uploads++;
        }
      }
      try {
        for (const n of await fsp.readdir(pendingDir(uid))) {
          const p = path.join(pendingDir(uid), n);
          const x = await readJson(p);
          if (x && nowMs - Date.parse(x.createdAt || 0) > PENDING_TTL_MS) await fsp.rm(p, { force: true });
        }
      } catch {}
    });
  }
  log(`purge: ${purged} trashed file(s) older than ${TRASH_DAYS} days, ${uploads} stale upload(s)`);
  return { purged, uploads };
}

// ---------- My Files API ----------
async function cubbyApi(req, res, url, who) {
  const uid = who.uid;
  const p = url.pathname;
  const reply = (r) => send(res, req, r.status, r.body);
  const post = req.method === "POST";
  const get = req.method === "GET";
  if (p === "/cubby/index" && get) {
    await ensureUser(uid);
    await maybeMigrate(uid);
    const docs = await listDocs(uid);
    return send(res, req, 200, { files: docs.map((d) => publicDoc(d)), folders: await allFolders(uid, docs), usage: await usage(uid) });
  }
  if (p === "/cubby/ensure" && (post || get)) {
    const created = await ensureUser(uid);
    await maybeMigrate(uid);
    return send(res, req, 200, { created, usage: await usage(uid) });
  }
  if (p === "/cubby/usage" && get) return send(res, req, 200, { usage: await usage(uid) });
  if (p === "/cubby/audit" && get) return send(res, req, 200, { entries: await readAudit(uid) });
  if (p === "/cubby/search" && get) {
    const q = String(url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 100);
    if (!q) return send(res, req, 200, { files: [], folders: [] });
    const docs = await listDocs(uid);
    const files = docs.filter((d) => displayName(d).toLowerCase().includes(q) || folderOf(d).toLowerCase().includes(q)).slice(0, 200);
    const folders = (await allFolders(uid, docs)).filter((f) => f.toLowerCase().includes(q)).slice(0, 50);
    return send(res, req, 200, { files: files.map((d) => publicDoc(d)), folders });
  }
  if (p === "/cubby/trash" && get) return send(res, req, 200, { files: (await listTrash(uid)).map(publicTrash), days: TRASH_DAYS });
  let m = /^\/cubby\/folders\/(create|rename|delete)$/.exec(p);
  if (m && post) return reply(await folderOp(uid, m[1], await readJsonBody(req)));

  if (p === "/cubby/uploads") {
    if (get) return send(res, req, 200, { uploads: (await listUploads(uid)).map(publicUpload) });
    if (post) return reply(await startUpload(uid, await readJsonBody(req)));
  }
  m = /^\/cubby\/uploads\/([a-f0-9]{16})(?:\/(complete|cancel))?$/.exec(p);
  if (m) {
    const [, u, action] = m;
    if (!action && get) {
      const rec = await readUpload(uid, u);
      return rec ? send(res, req, 200, { upload: publicUpload(rec) }) : send(res, req, 404, { error: "upload not found" });
    }
    if (!action && req.method === "PUT") return reply(await putChunk(req, uid, u, url));
    if (action === "complete" && post) return reply(await completeUpload(uid, u, await readJsonBody(req)));
    if (action === "cancel" && post) {
      await withLock(`up:${uid}:${u}`, () => dropUpload(uid, u));
      return send(res, req, 200, { ok: true });
    }
  }

  m = /^\/cubby\/files\/([a-f0-9]{16})(?:\/(link|rename|move|delete|copy))?$/.exec(p);
  if (m) {
    const [, id, action] = m;
    if (!action && get) {
      const d = await readDoc(uid, id);
      return d ? send(res, req, 200, { file: publicDoc(d) }) : send(res, req, 404, { error: "file not found" });
    }
    if (action === "link" && get) {
      const d = await readDoc(uid, id);
      if (!d) return send(res, req, 404, { error: "file not found" });
      const link = fileLink(uid, d, url.searchParams.get("mode") === "inline");
      await audit(uid, uid, link.inline ? "preview" : "download", d);
      return send(res, req, 200, link);
    }
    if (!post) return send(res, req, 405, { error: "method" });
    const body = action === "delete" ? {} : await readJsonBody(req);
    return withLock(uid, async () => {
      const d = await readDoc(uid, id);
      if (!d) return send(res, req, 404, { error: "file not found" });
      if (action === "delete") {
        await trashDoc(uid, d, uid);
        return send(res, req, 200, { ok: true });
      }
      if (action === "rename") {
        let { name, ext } = splitName(body.name);
        // The type stays: "photo.png" renamed "beach" is "beach.png".
        if (ext !== extOf(d)) name = cleanName(body.name, 180);
        if (!name) return send(res, req, 400, { error: "name required" });
        const unique = await uniqueName(uid, folderOf(d), name, extOf(d), d.id);
        if (unique !== name) return send(res, req, 409, { error: "There is already a file with that name in this folder." });
        const next = { ...d, name };
        await writeDoc(uid, next);
        await audit(uid, uid, "rename", next, { from: displayName(d) });
        return send(res, req, 200, { file: publicDoc(next) });
      }
      if (action === "copy") {
        const folder = cleanFolder(body.folder);
        if (folder === null) return send(res, req, 400, { error: "bad folder" });
        const u = await usage(uid);
        const size = d.size || 0;
        if (u.used + size > u.quota) {
          return send(res, req, 413, { error: "Not enough room in My Files.", over: "quota", used: u.used, quota: u.quota });
        }
        const now = new Date().toISOString();
        const next = {
          id: newDocId(),
          kind: d.kind,
          name: d.name,
          ext: extOf(d),
          folder,
          version: 0,
          size,
          sha256: d.sha256,
          createdAt: now,
          updatedAt: now,
        };
        while ((await exists(docMetaPath(uid, next.id))) || (await exists(path.join(trashDir(uid), `${next.id}.json`)))) next.id = newDocId();
        next.name = await uniqueName(uid, folder, d.name, extOf(d));
        try {
          await fsp.copyFile(path.join(docsDir(uid), blobName(d)), path.join(docsDir(uid), blobName(next)));
          await fsp.chmod(path.join(docsDir(uid), blobName(next)), 0o600);
        } catch {
          return send(res, req, 404, { error: "file not found" });
        }
        await writeDoc(uid, next);
        await addFolder(uid, folder);
        await audit(uid, uid, "copy", next, { from: d.id });
        log(`copied uid=${uid} doc=${d.id} -> ${next.id}`);
        return send(res, req, 200, { file: publicDoc(next) });
      }
      // move
      const folder = cleanFolder(body.folder);
      if (folder === null) return send(res, req, 400, { error: "bad folder" });
      const name = await uniqueName(uid, folder, d.name, extOf(d), d.id);
      const next = { ...d, folder, name };
      await writeDoc(uid, next);
      await addFolder(uid, folder);
      await audit(uid, uid, "move", next, { from: folderOf(d) });
      return send(res, req, 200, { file: publicDoc(next) });
    });
  }
  m = /^\/cubby\/trash\/([a-f0-9]{16})\/(restore|purge)$/.exec(p);
  if (m && post) {
    const [, id, action] = m;
    return withLock(uid, async () => {
      const t = await readTrashed(uid, id);
      if (!t) return send(res, req, 404, { error: "not in the trash" });
      if (action === "purge") {
        const body = await readJsonBody(req);
        const permit = purgePermitOk(body.permit, uid, id, TICKET_SECRET);
        if (!permit.ok) return send(res, req, 403, { error: "Confirm with your sign-in method first. Nothing was changed." });
        if (!(await rememberPurgePermit(uid, permit.nonce))) {
          return send(res, req, 403, { error: "That confirmation was already used. Nothing was changed." });
        }
        await purgeTrashed(uid, t, uid);
        return send(res, req, 200, { ok: true });
      }
      return send(res, req, 200, { file: publicDoc(await restoreDoc(uid, t, uid)) });
    });
  }

  m = /^\/cubby\/admin\/(transfer|quota)$/.exec(p);
  if (m && post) {
    if (!who.admin) {
      await adminAudit({ actor: uid, action: `${m[1]}-denied` });
      return send(res, req, 403, { error: "admin only" });
    }
    const body = await readJsonBody(req);
    if (m[1] === "transfer") {
      const from = String(body.from || "");
      const to = String(body.to || "");
      if (!UID_RE.test(from) || !UID_RE.test(to) || from === to) return send(res, req, 400, { error: "bad from/to" });
      return send(res, req, 200, await transferCubby(uid, from, to, body.label));
    }
    const target = String(body.uid || "");
    if (!UID_RE.test(target)) return send(res, req, 400, { error: "bad uid" });
    const bytes = body.bytes == null ? null : Number(body.bytes);
    if (bytes !== null && (!Number.isInteger(bytes) || bytes < 0 || bytes > MAX_QUOTA)) return send(res, req, 400, { error: "bad bytes" });
    return withLock(target, async () => {
      await ensureUser(target);
      const s = await readSettings(target);
      if (bytes === null) delete s.quotaBytes;
      else s.quotaBytes = bytes;
      await writeAtomic(settingsPath(target), JSON.stringify(s));
      await audit(target, uid, "quota", null, { quota: bytes ?? DEFAULT_QUOTA });
      await adminAudit({ actor: uid, action: "quota", uid: target, quota: bytes ?? DEFAULT_QUOTA });
      return send(res, req, 200, { usage: await usage(target) });
    });
  }
  return send(res, req, 404, { error: "not found" });
}

// ---------- server ----------
// /crok/* is the primary path. /boss/* is a deprecated alias for one release
// (saved OnlyOffice sessions still call /boss/callback). Remove the /boss
// alias after the next release.
function route(p) {
  return String(p || "").replace(/^\/(?:boss|crok)(?=\/|$)/, "") || "/";
}
async function handle(req, res) {
  const url = new URL(req.url || "/", ORIGIN);
  url.pathname = route(url.pathname);
  const p = url.pathname;
  if (req.method === "OPTIONS") return send(res, req, 204, "");
  if (p === "/callback") {
    if (req.method !== "POST") return send(res, req, 405, { error: 1 });
    return callback(req, res, url);
  }
  if (p.startsWith("/sample/")) {
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, req, 405, { error: "method" });
    return serveSample(req, res, url);
  }
  if (p.startsWith("/file/") || p.startsWith("/cubby/get/")) {
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, req, 405, { error: "method" });
    return p.startsWith("/file/") ? serveFile(req, res, url) : serveLink(req, res, url);
  }
  const isDocs = p === "/docs" || p.startsWith("/docs/");
  const isSession = p === "/session";
  const isCubby = p.startsWith("/cubby/");
  if (!isDocs && !isSession && !isCubby) return send(res, req, 404, { error: "not found" });
  const who = verifyTicket(ticketFrom(req, url));
  if (!who) return send(res, req, 401, { error: "sign in again" });
  if (isCubby) return cubbyApi(req, res, url, who);
  if (isDocs) return docsApi(req, res, url, who.uid);
  const kind = kindOf(url.searchParams.get("kind"));
  const pane = paneOf(url.searchParams.get("pane"));
  if (!kind || !pane) return send(res, req, 400, { error: "bad kind or pane" });
  const r = await session(who.uid, kind, pane, url.searchParams.get("doc") || "", url.searchParams.get("name") || "");
  return send(res, req, r.status, r.body);
}

function main() {
  if (process.argv.includes("--doctor")) {
    reportOfficeScanner().then((row) => process.exit(row.ok ? 0 : 1));
    return;
  }
  refuseToStart();
  if (process.argv.includes("--purge")) {
  const arg = process.argv.find((a) => a.startsWith("--now="));
  const now = arg ? Date.parse(arg.slice(6)) : Date.now();
  if (!Number.isFinite(now)) {
    process.stderr.write("bad --now\n");
    process.exit(2);
  }
  purgeAll(now).then(
    () => process.exit(0),
    (err) => {
      process.stderr.write(`purge failed: ${err && err.message ? err.message : err}\n`);
      process.exit(1);
    },
  );
} else {
  http
    .createServer(async (req, res) => {
      try {
        await handle(req, res);
      } catch (err) {
        log(`error ${req.method} ${(req.url || "").split("?")[0]}: ${err && err.message ? err.message : err}`);
        if (!res.headersSent) send(res, req, 500, { error: "server error" });
        else res.destroy();
      }
    })
    .listen(PORT, HOST, () => {
      process.stdout.write(`crok-office-session (CROK office + My Files) on ${HOST}:${PORT}\n`);
      void reportOfficeScanner();
      void migrateAll();
    });
  }
}

if (require.main === module) main();

module.exports = {
  handle,
  route,
  docKey,
  nextDocVersion,
  setOfficeTestHooks,
  signJwt,
  purgePermitOk,
  sampleSig,
  sampleUrl,
  readOfficeEnv,
  defaultOfficeStore,
  configuredEnv,
  macOk,
  FILE_LABEL,
  FILE_LABEL_OLD,
  CALLBACK_LABEL,
  CALLBACK_LABEL_OLD,
  ALLOWED_ORIGINS,
  DEFAULT_ALLOWED_ORIGINS,
  allowedOriginsFrom,
  originAllowed,
};
