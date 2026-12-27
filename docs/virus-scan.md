# Virus scan

Every file that enters CROK through an upload is scanned before it is saved. The scanner is the existing ClamAV container, the virus scan container (`crok-clamav`). It is `ajilaag/clamav-rest`: clamd with a warm signature database, behind an authenticated HTTPS gateway. CROK posts the file as multipart field `file` to `/v2/scan`. A `CLAMAV_URL` that ends in `/scan` is called as `/v2/scan`.

Clean is HTTP 200 and a JSON array whose every `Status` is `OK`. A signature match (`Status` `FOUND`, often HTTP 406) is rejected with "This file was rejected. The virus scan found a threat." If the gateway is missing, the certificate cannot be read, or the call fails, the file is rejected with "Virus scanner unavailable. The file was not saved." Nothing is written in that case. On the office container the upload or the office save is deleted when the result is anything other than clean.

Nothing in CROK is reachable without authentication, including on the LAN. the virus scan container does not listen for raw clamd on port 3310. `CLAMD_HOST` and `CLAMD_PORT` are not settings. If either name is set, uploads stay closed until it is unset.

`sudo crok doctor` on the app container and the staging container exits 1 until the gateway answers. Diagnostics → System shows the same result on the File scan line. On the office container, `node office-session.js --doctor` is the office health check for the scanner. It exits 1 until the gateway answers with the bearer. The signer writes that same line when it starts. The URL, the bearer, and the certificate are not printed.

## Required before the deploy

Ops does this on the virus scan container after the owner's OK, and before the signer that scans is deployed. Until it is done, a My Files upload or an office save on the office container fails closed and the new file is deleted.

1. Admit `192.0.2.151` (the office container) to the authenticated HTTPS gateway.
2. nftables: put that allow in its own file, for example `/etc/nftables.d/crok.nft`, applied by a oneshot unit or an include. `/etc/nftables.conf` starts with `flush ruleset`. Do not run `systemctl restart nftables`. Restarting `nftables.service` loads that file and wipes rules Docker installed.
3. Add `192.0.2.151` to the gateway unit's `IPAddressAllow`. Keep the addresses already listed, including the app container and the staging container. Reload that unit. Do not restart `nftables.service`.

On the virus scan container, `StreamMaxLength`, `MaxFileSize`, and `MaxScanSize` must each be at least `2G`, and the gateway must accept a request body of at least 2 GB. The default `StreamMaxLength` of 25M makes a larger My Files upload fail the scan, and the signer deletes it. The signer already refuses a file over 2 GB with "This file is over the 2 GB limit." A scan waits at least 5 minutes, about 5 seconds per megabyte, and at most 40 minutes (2400 seconds, under the gateway timeout of 2700 seconds). `CLAMAV_FILE_TIMEOUT_MS` replaces that wait when it is an integer from 1000 through 2400000. A client deadline says "Virus scan timed out. Try again." A refused or unreachable gateway is tried once more after about 2 seconds, then "Virus scanner unavailable. Try again."

## Where it runs

the virus scan container is already that container. It is not a new box. Prod the app container, staging the staging container, and the office signer on the office container are the clients. The files host the files container does not scan. 821 reaches the gateway only after the admit step above.

The gateway the shop uses is `https://192.0.2.81:9443/scan`. A call without the bearer gets HTTP 401 and the upload is rejected. The clients pin the CA with `CLAMAV_CA_FILE`. The gateway does not receive the shared Cloudflare Access pair.

clamd stays warm inside the virus scan container. Give the container about 3 GB of RAM. `freshclam` updates signatures and notifies the running daemon. Do not restart clamd for each update. A restart drops the database, and uploads fail closed until it is loaded again.

A single-box install may set `CLAMD_SOCKET` to an absolute unix socket on that same machine (`crok module enable recruit`, usually `/run/clamav/clamd.ctl`). That socket is not a network address. Leave it unset on the app container, the staging container, and the office container. If it is set, it is the scanner, and a dead socket does not fall through to the network.

## What gets sent

The bytes already in hand are written to the HTTPS request in 64 KB views. They are not copied into a second buffer first. A My Files upload arrives in 8 MB chunks straight from the browser to the signer on the office container, up to 2 GB, so it skips the app. The signer scans that file once, when the last chunk lands, and deletes it on anything other than clean. An OnlyOffice save is scanned on the office container before the new bytes replace the stored file. The previous file stays when the scan is not clean.

`https://192.0.2.81:9443` was not reachable from this build host, so the gateway itself was not timed. Two local measurements are separate. Posting the multipart body to a loopback stand-in that answers immediately (no ClamAV) took a median of 3 ms for a 1 MB PDF, 13 ms for an 8 MB PDF, and 24 ms for a 1.6 MB JPEG. ClamAV 1.5.4 INSTREAM, signatures already loaded, on this same host was 4 ms, 17 ms, and 5 ms for those three files. A real call is about those two parts plus one TLS handshake on the LAN. That is an estimate, not a measurement of the shop gateway. A call with no bearer is HTTP 401 and the file is rejected.

| File | Size | What was measured |
| --- | --- | --- |
| PDF | 1 MB | 4 ms INSTREAM inside ClamAV 1.5.4. The gateway adds one LAN TLS request. |
| PDF | 8 MB | 17 ms INSTREAM. One sample took 436 ms. |
| JPEG | 1.6 MB | 5 ms INSTREAM. |
| EICAR | 68 bytes | Rejected in 3 ms by that clamd. The gateway returns `FOUND` and CROK rejects the upload. |

## Env names

Doctor and Diagnostics print set or missing. They do not print the URL, the bearer, or the certificate.

the app container and the staging container already have these in `/etc/crok/env.d/host-carryover.env`:

| Name | Value |
| --- | --- |
| `CLAMAV_URL` | `https://192.0.2.81:9443/scan` |
| `CLAMAV_TOKEN` | The bearer that gateway checks. Without it the gateway returns 401 and the upload is rejected. |
| `CLAMAV_CA_FILE` | `/etc/crok/clamav-ca.crt` |

the office container uses the same three names in `/etc/crok-office.env`, the file `crok-office-session` already loads:

| Name | Value |
| --- | --- |
| `CLAMAV_URL` | `https://192.0.2.81:9443/scan` |
| `CLAMAV_TOKEN` | The same bearer the app container and the staging container use. Without it the gateway returns 401, office doctor stays failing, and the upload is deleted. |
| `CLAMAV_CA_FILE` | `/etc/crok-office/clamav-ca.crt` |

Install the gateway CA PEM at `/etc/crok-office/clamav-ca.crt` on the office container. The user that runs `crok-office-session` must be able to read it. Mode 640 is enough when the group is that user. The PEM stays out of the env file.

Leave `CLAMD_SOCKET`, `CLAMD_HOST`, and `CLAMD_PORT` unset. A set `CLAMD_HOST` or `CLAMD_PORT` closes uploads. `CLAMD_SOCKET` is only a unix socket on a single-box install, never a port. The shared `CF_ACCESS_*` pair is never sent to the scanner.

After the names are loaded on 871 or 873, `sudo crok doctor` should print `Authenticated scanner answering. Uploads are scanned before they are saved.` and exit 0 aside from any other check that fails for its own reason. Diagnostics → System, File scan, shows that line in green.

On the office container, after `crok-office-session` has been restarted so it loads `/etc/crok-office.env`, run the signer's own doctor with that environment file. Use the `office-session.js` path the unit already runs, from the directory that also contains `scan-gateway.mjs`:

```
sudo systemd-run --wait --pipe --collect \
  --property=EnvironmentFile=/etc/crok-office.env \
  /usr/bin/node /path/from/the/crok-office-session/unit/office-session.js --doctor
```

The command prints one line. It exits 1 until the gateway answers with the bearer. It does not print the URL, the bearer, or the certificate. The same line is written to the signer journal at startup.

## What is scanned

On 871 and 873, `requireCleanUpload` runs before the shop copy is stored: job files, estimate files, bid packets, expense receipts, purchasing documents, letterhead and accreditation images, vault and knox drops, starter files in Job Settings, account and shop imports, estimating workbooks, mail attachments the person attaches, local AI documents and chat images, system import files (Developer > Import), recruit and careers resumes (the file itself, before it is sealed), and an office file saved onto a job (`storeOfficeToJob`). Those app-side scans stay as they are. CRM has no file upload.

On 821, My Files `completeUpload` scans the finished upload once, and `storeResult` scans an OnlyOffice save before it is written. Both use the shared gateway client (`CLAMAV_URL`, bearer, pinned CA). A result other than clean deletes the upload, or leaves the previous office file in place.
