# Windows tab: CROK single sign-on into Guacamole

The Windows tab (screen 770) opens win-bench (192.0.2.211, RDP) through Apache Guacamole at
`https://windows.crok.us.com/guacamole`. With this setup a signed-in CROK user clicks the tab and
lands straight in the session. Guacamole still authenticates every session; it trusts a
short-lived token that only CROK can make (shared secret). Nothing becomes reachable without a
login. Cloudflare Access in front of `windows.crok.us.com` breaks one-click sign-in; see below.

The repo does not record which CT runs Guacamole. Confirm it (it is the host behind the
`windows.crok.us.com` tunnel) and note it here.

## How it works

1. User clicks Windows. CROK's server checks: Windows module on for the company, `GUAC_URL`
   set, and the user is owner, developer, admin, IT admin or IT.
2. CROK builds JSON `{ username: <email>, expires: now+60s, connections: { "win-bench": rdp } }`,
   signs it (HMAC-SHA256) and encrypts it (AES-128-CBC) with `GUAC_JSON_SECRET`.
   This is the format of Guacamole's **guacamole-auth-json** extension.
3. The CROK server posts that blob to Guacamole `/api/tokens` and keeps the session pass.
   The browser never receives the blob, the signing key, or the pass.
4. CROK draws the desktop in the Windows pane with the Guacamole client library
   (`guacamole-common-js`). The tunnel is same-origin (`/api/windows/tunnel/<ticket>`).
   CROK's server proxies it to Guacamole `/tunnel` and adds the pass there.
   Guacamole's web app (home, menus, login, reconnect bar) is not loaded.
5. If the desktop drops, the pane says "Reconnecting to Windows..." and retries:
   first with the same pass, then by ending that session and minting a new one.
   After repeated failures it says the machine is not answering and waits for Try again.
   A second window takes over the session. Hiding or leaving the tab disconnects it.
   The user only gets the one connection in the blob. The Windows password is not stored in the
   browser and is not passed on a command line.

The old `/api/windows/launch` address still requires a CROK session. It returns to the Windows
page. It does not redirect to Guacamole.

## Modes (Windows is optional per company)

| Company setting (CROKPIT > Settings) | `GUAC_URL` | `GUAC_JSON_SECRET` | Result |
| --- | --- | --- | --- |
| off | any | any | Tab hidden, no Guacamole calls |
| on (default) | missing | any | Tab hidden |
| on | set | missing/bad | Tab shown. CROK says sign-in is not configured and does not open a separate login |
| on | set | set, and `GUAC_RDP_USERNAME` plus `GUAC_RDP_PASSWORD` | Auto sign-in |
| on | set | set, username or password missing | Tab shown. CROK does not open Guacamole. The Windows tab says sign-in is not configured |

## Credentials

Automatic sign-in builds a new RDP connection inside the signed JSON. It does not open Guacamole database connection 1, and it does not read the username or password stored on that connection. `GUAC_RDP_USERNAME` and `GUAC_RDP_PASSWORD` are the source. `GUAC_RDP_DOMAIN` is optional.

If either required name is missing, CROK does not redirect to Guacamole and the user does not see Guacamole's Username, Password, and Domain dialog. The Windows tab says: "Windows sign-in isn't configured on this server. An admin needs to set the Windows RDP credentials." An Owner or Admin also sees the variable names. The value is never shown.

`crok doctor` exits 1 in that case. Diagnostics → System shows Windows sign-in in red. `crok update` prints a warning after the app is healthy. That warning does not fail the update and does not roll the release back.

Manual mode does not open connection 1. The tab stays in CROK until automatic sign-in is configured. The saved client id remains `MQBjAHBvc3RncmVzcWw=` unless `GUAC_MANUAL_CLIENT_ID` is set, and it is not loaded.

## CROK env vars (`/etc/crok/env.d/integrations.env`)

- `GUAC_URL` = `https://windows.crok.us.com/guacamole` (required, else the tab hides)
- `GUAC_JSON_SECRET` = 32 hex chars, same value as `json-secret-key` on Guacamole (secret)
- Required for automatic sign-in: `GUAC_RDP_USERNAME` and `GUAC_RDP_PASSWORD`. Optional `GUAC_RDP_DOMAIN`.
- Optional: `GUAC_CONNECTION_ID` (default `win-bench`), `GUAC_RDP_HOST` (default `192.0.2.211`),
  `GUAC_RDP_PORT` (3389), `GUAC_TOKEN_TTL_SECONDS` (default 60, clamped 10–300), `GUAC_MANUAL_CLIENT_ID`.
- Optional, for the redirected drive: `GUAC_DRIVE_ROOT` = `/var/lib/crok/windows-drive`.
  CROK ignores any other folder. Leave this unset until the mounts below exist.

## Admin: install the extension on the Guacamole host

Ask the network admin first, per the standing rule. Do not print the secret at any step.

1. Find the version (the jar must match exactly):
   `ls /var/lib/tomcat*/webapps/ | grep -i guac` and
   `unzip -p /var/lib/tomcat*/webapps/guacamole.war META-INF/MANIFEST.MF | grep -i version`
   (or the Docker image tag if Guacamole runs in Docker, e.g. `guacamole/guacamole:1.5.5`).
2. Download the matching `guacamole-auth-json-<VERSION>.tar.gz` from
   `https://downloads.apache.org/guacamole/<VERSION>/binary/` (check the `.sha256`), extract, and copy
   `guacamole-auth-json-<VERSION>.jar` into `/etc/guacamole/extensions/` (GUACAMOLE_HOME).
   The postgresql extension stays, so manual logins keep working.
   Docker image: set env `JSON_ENABLED=true` and `JSON_SECRET_KEY` instead of copying the jar.
3. Make the secret into a root-only file, never on screen:
   `umask 077; openssl rand -hex 16 > /root/guac-json-secret`
4. Add to `/etc/guacamole/guacamole.properties` without echoing it:
   `printf 'json-secret-key: %s\n' "$(cat /root/guac-json-secret)" >> /etc/guacamole/guacamole.properties`
   Optional: `json-trusted-networks:` is not needed. CROK exchanges the pass on the server. The browser does not receive it.
5. Restart: `systemctl restart tomcat9` (or `tomcat10`, or `docker restart guacamole`).
   Check `journalctl -u tomcat9 -n 50 | grep -i json` for "Extension \"Encrypted JSON Authentication\" loaded".
6. Give the owner the value for `GUAC_JSON_SECRET` through a private channel (e.g. he reads it
   from the file in his own shell and writes it into `/etc/crok/env.d/integrations.env` on the app container and the staging container). Do not paste it in chat.
   Set `GUAC_URL` in that same file, then restart `crok`.
7. Verify: the owner clicks Windows in CROK, lands in win-bench with no Guacamole login.
   Negative checks: open `https://windows.crok.us.com/guacamole/` directly → still asks for login;
   a non-IT user gets "You do not have Windows access"; turning Windows off in Settings hides the tab.

Rollback: remove the jar (or the `json-secret-key` line) and restart. CROK falls back to the
manual login automatically if `GUAC_JSON_SECRET` is removed from `/etc/crok/env.d/integrations.env`.

## Mouse pointer (Windows cursor)

Guacamole's RDP default color depth is 16-bit. Windows draws its pointer as a 32-bit image.
At 16-bit the session keeps Guacamole's small square placeholder instead of the Windows arrow,
I-beam, and resize pointers.

SSO already sends `color-depth` = `32` inside the signed win-bench connection. Nothing to change
on the server for that path, and no secret is involved. The next Windows open uses it.

Manual mode does not use that JSON. It opens the saved Guacamole connection (postgresql
connection 1, client id `MQBjAHBvc3RncmVzcWw=` unless `GUAC_MANUAL_CLIENT_ID` is set). In
Guacamole's admin UI, edit that connection, set **Color depth** to **True color (32-bit)**, and
save. The next login picks it up. No restart, and do not paste any secret.

Leave these alone. They do not replace the placeholder:

- There is no RDP "cursor" / remote-cursor setting. That option exists only for VNC, where
  "remote" is the square dot.
- **Resize method** only changes the desktop size.
- **Disable glyph caching** is ignored. guacd turns glyph caching off itself.

CROK draws the desktop with the Guacamole client library, in the Windows pane. The pointer
is the one Windows sends at 32-bit color. Keyboard, clipboard, and display scaling stay in that client.

## Cloudflare Access on windows.crok.us.com (why users see two logins)

Checked 2026-10-13: `https://windows.crok.us.com/guacamole/` answers 302 to Cloudflare Access
(`little-bread-ce88.cloudflareaccess.com`). When a CROK user without an Access cookie clicks Windows:

1. Access intercepts the signed `?data=` URL and asks for the email code (login #1).
2. Access sends the browser back to the path only; the `#/client/...` part is lost, and by the time
   the code is typed the 60 s token has usually expired.
3. Guacamole gets no valid token, so it shows its own login (login #2).

CROK cannot fix this in code: the Access cookie is on windows.crok.us.com and CROK never sees it.

### Ask for Admin (confirm with the owner first; Cloudflare change)

In Zero Trust > Access > Applications, on the app for `windows.crok.us.com`:

- Add a policy **above** the existing one: Action **Bypass**, Include **Everyone**, scoped to
  the `windows.crok.us.com/guacamole` path (a separate Access application for that path if the
  current app covers the whole host). Keep any other paths on the host behind the current policy.
- Do not change the tunnel, DNS, or any apex crok.us.com records.

Why this still meets "nothing is reachable without authentication": Guacamole itself refuses every
request without a login. The only ways in are (a) a CROK-signed token that CROK issues only to a
signed-in user with Windows access, valid 60 s, for one connection, or (b) a Guacamole account
login. Recommended alongside the bypass: enable Guacamole's TOTP extension
(`guacamole-auth-totp`, Docker env `TOTP_ENABLED=true`) so (b) needs a second factor, and confirm
the `guacadmin` default password is changed. Extra hardening if the owner wants it: a Cloudflare WAF
rate-limit rule on `/guacamole/api/tokens`.

Rejected alternative: keeping Access and raising the token TTL. The user still gets the email code,
and the client link is still lost on the Access redirect.

Verify after: in a private window, sign in to CROK, Apps > Windows opens straight into win-bench;
opening `https://windows.crok.us.com/guacamole/` directly shows the Guacamole login (not a session).
Rollback: delete the Bypass policy.

## What has to be true on the Guacamole host

Do not change Guacamole, Cloudflare, or the tunnel until the owner says so. CROK does not do this itself.

The browser no longer opens `GUAC_URL`. The CROK server does, for two paths only:

- `POST <GUAC_URL>/api/tokens` with the encrypted pass
- `<GUAC_URL>/tunnel` for the HTTP tunnel (`connect`, `read`, `write`)

Both are part of a normal Guacamole install once `guacamole-auth-json` is loaded. No new extension, no WebSocket proxy, and no new public route.

If Cloudflare Access still sits in front of that host, the Bypass for `/guacamole` has to include `/guacamole/api/tokens` and `/guacamole/tunnel`, not only the HTML page. A redirect to Access on the server call is treated as the machine not answering. Do not put an Access cookie on the CROK server.

`GUAC_URL` must be an https URL the CROK process can fetch. If the public name hairpins or Access blocks the server, point `GUAC_URL` at an internal https URL with the same `/guacamole` path. Do not put the signing key or the Windows password in the browser, in a command line, or in chat.

## Admin runbook — apply only after the owner says so

Do not change Guacamole, win-bench, the firewall, or Cloudflare until the owner has said yes.
Do not print a password. Do not put a password on a command line. Do not paste one into chat.
CROK already refuses a Windows open that is not signed in, including from the LAN.

The code in this repository is already the part CROK can do. The steps below are the part that
has to happen on the machines.

### 1. Sign-in, without a second login

1. Confirm `guacamole-auth-json` is installed and `GUAC_JSON_SECRET` matches on Guacamole and in
   `/etc/crok/env.d/integrations.env`, using the steps earlier in this file.
2. Leave `GUAC_RDP_DOMAIN` unset. A domain would send the session to Active Directory.
   CROK does not use Active Directory. Windows accounts are local accounts on win-bench.
3. Apply the Cloudflare Access bypass above, or the redirect is stripped and Guacamole shows its own login.
4. `ops/guacamole/hide-status.css` is not required. CROK does not show Guacamole's page or its
   reconnect bar. Leaving that file in place is harmless. Do not hide `.login-ui` on the
   Guacamole host: a direct visit should still show Guacamole's own login.
5. Check: the owner clicks Apps > Windows and lands in the desktop. Close that window, click Reconnect,
   and Guacamole does not ask for a username. Opening `https://windows.crok.us.com/guacamole/`
   directly still asks.

### 2. One Windows account per CROK person, and a Microsoft license seat

1. On the Windows tab, Directory, an owner or admin imports a CSV or an LDIF.
   CROK adds those people to this shop and records a Windows login plus a license seat label.
   Password columns in the file are ignored. The file is virus-scanned and is not kept.
   The change log records how many people were imported.
2. On win-bench, create a **local** user for each login name (the Directory row, or the part of
   the email before `@` when there is no row yet). Do not join a domain. Do not put the account
   in Administrators.
3. On the Windows box, set that local account's password to the same value already stored as
   `GUAC_RDP_PASSWORD`. Type it into the Windows account screen. Do not echo it, and do not pass
   it as an argument.
4. In the Microsoft 365 admin center, assign the license named on that person's seat
   (for example Microsoft 365 Apps). CROK does not call Microsoft. The seat in CROK is only the label.
5. People who have no Directory row yet still use the shared `GUAC_RDP_USERNAME` until a row exists.

### 3. Drives — own files and job files only

Windows may see two things:

| Letter | Share | Mode |
| --- | --- | --- |
| U: | `\\files\users\<shop>\<windows login>` | Read/write. This person's My Files (`knox/cubby`) only. |
| J: | `\\files\jobs\<shop>\<job number>` | Read/write when their Job access is edit or admin. Read-only when it is view. One folder per job number (`000001-2026`). |

Do not map Accounting, estimates, expenses, local AI, hiring, vault, software, chat, or any other
module. Do not share the whole `knox/crok/jobs-files` dataset. The allowed shape is the function
`windowsDriveGrants` in `src/lib/windows-core.ts`.

Preferred path, so win-bench has no route of its own to the file server:

1. On the guacd host, create `/var/lib/crok/windows-drive/<shop id>/<user id>/`.
   When the shop id is that person's id, the folder is `/var/lib/crok/windows-drive/<user id>/` once.
   CROK creates that folder when this machine already has the `windows-drive` root. Otherwise guacd creates the last directory.
2. Inside it, mount only `Mine` (that user's cubby) and `Jobs/<job number>` (that job's files).
3. Set `GUAC_DRIVE_ROOT=/var/lib/crok/windows-drive` in `/etc/crok/env.d/integrations.env` and restart `crok`.
   CROK then turns on Guacamole drive redirection for that folder only. Any other root is ignored.
4. Mode on `Jobs/<job number>` follows the same read/write rule as the table above.

If you also map drives from inside Windows, map only U: and J: as in the table. No other letters.

### 4. Firewall on win-bench (192.0.2.211)

Default deny.

Inbound:

- Allow TCP 3389 from the guacd host only.
- Deny every other inbound host, including the rest of the LAN.

Outbound:

- Allow DNS to the shop resolver.
- Allow TCP 443 only to Microsoft activation (`activation.sls.microsoft.com`,
  `validation.sls.microsoft.com`, `licensing.mp.microsoft.com`, `purchase.mp.microsoft.com`)
  when that person has a license seat.
- Allow TCP 445 to the file host only if you mapped U: and J: from inside Windows.
  Skip this rule when the Guacamole drive above is the only path.
- Deny TCP 5432 (Postgres) and every path to Accounting or another module.

### 5. Standard users cannot shut Windows down

A shutdown from inside the desktop leaves a dead window. Block it for standard users.
Keep the local Administrator able to shut the machine down for maintenance.

1. `mmc` → add Group Policy Object Editor → Browse → Users → **Non-Administrators**.
2. User Configuration → Administrative Templates → Start Menu and Taskbar →
   **Remove and prevent access to the Shut Down, Restart, Sleep, and Hibernate commands** → Enabled.
3. Local Security Policy → Local Policies → User Rights Assignment →
   **Shut down the system** → Administrators only. Remove Users.
4. **Force shutdown from a remote system** → Administrators only.
5. As Administrator, turn sleep and hibernate off so the desktop does not go quiet on its own:

   ```
   powercfg /hibernate off
   powercfg /change standby-timeout-ac 0
   powercfg /change hibernate-timeout-ac 0
   ```

6. Sign in as a standard user. Start has no Shut down. `shutdown /s /t 0` says access is denied.
   The Administrator account can still shut down.

### 6. If the desktop is already off

CROK's Reconnect button opens a new session from the CROK sign-in. It does not power the machine
on by itself. On the hypervisor, as root, a timer that starts win-bench when it is stopped:

```
qm status WIN_VMID | grep -q stopped && qm start WIN_VMID
```

Replace `WIN_VMID` with the win-bench VM id. Do not put a password in that timer.
After the owner agrees, enable the timer. Then: shut the VM down as Administrator, wait for the
timer, click Reconnect in CROK, and the desktop comes back without a Guacamole login.

### Rollback

Remove `GUAC_DRIVE_ROOT`, remove the Non-Administrators policy, and delete the bypass policy.
CROK keeps requiring sign-in. A missing drive root simply shares no drive.
