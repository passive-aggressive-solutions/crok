# Sign-in methods and step-up

Login and a major delete, import, or restore are different checks.

Login is the password, then a second step. That pass is per device (`shop_mfa_ok`). Signing in on a phone does not clear the computer. The step-up grant does not replace that pass.

People with no passkey, in a shop that does not require one, confirm with the authenticator. Once a person has a passkey, or the shop requires passkeys, the second step is the passkey. The authenticator and a secure email link do not finish that sign-in. A shop that requires passkeys and a person with none adds a passkey before the desk opens. An owner or admin resets passkeys after step-up (`resetUserPasskeys`).

## Passkey-only sign-in and passwordless owners

Passkey-only sign-in is a company switch, off by default (`shop_auth_policy.passkey_only`, migration 0282). Only an owner can change it, on My settings, Security tab, and saving asks for the step-up method first (action `passkey.only`). The owner needs a passkey of their own before turning it on.

When the switch is on, a person in that company who has a passkey signs in with the passkey alone: the login page shows **Sign in with a passkey** and no password box, and `/api/auth/sign-in/email` refuses the password for that person. The authenticator does not finish that sign-in (it already did not, once a person has a passkey). A person with no passkey keeps the password until they add one, so turning the switch on never locks anyone out. SMS is never a method.

An owner can also be created with no password at setup: on the owner step of `/setup`, tick **Use a passkey instead of a password** (shown only on https or localhost). Setup then stays on the owner passkey step until a passkey is saved, and cannot finish before that. That account signs in with its passkey alone, whatever the company switch says.

Passkey-first sign-in (`src/lib/auth/passkey-first.server.ts`, endpoints `/api/auth/passkey-first/options` and `/verify`) uses the same WebAuthn check as the second step: user verification required, expected origin and relying party id from the request, a single-use challenge taken atomically, and a counter that cannot go backwards. It goes through the same per-IP limit, per-email lockout, approved-email check, and auth log as a password sign-in. A verified passkey opens a normal session and the device pass for it.

Recovery: an owner or developer resets a person's passkeys after step-up (`resetUserPasskeys`). That person then signs in with their password again. A person with no password sets one from a new invite link (password reset only works for an account that already has a password). A sole owner with no password should keep a second passkey. No passkey row is changed or removed by the switch itself. Add a second passkey as a backup.

A major delete, import, restore, or contract-review signature asks for the person's default method. The gate is `requireMajorStepUp` in `src/lib/auth/mfa-methods-core.ts`. Contract signatures call `commitMajorStep` with the same grant. Catalog purge also asks for the account password first (`confirmAccountPassword` in `src/lib/auth/step-up.ts`). The password-plus-authenticator helper in that file is not this gate.

## Methods

Allowed methods, strongest first:

1. Passkey (WebAuthn). User verification is required: a PIN or biometric, not a bare tap. The server keeps the public key.
2. Secure email. One https link, single use, for 10 minutes. The subject and the body have no numeric code. The link value is stored only as a hash, and the message does not repeat that value beside the link.
3. The authenticator already on the account. SHA-1, 6 digits, 30 seconds (Proton Authenticator or Aegis).

SMS is not a method. A numeric code written in an email is not a method. A fallback is only another method this person has enrolled.

When the action does not name a method, the enrolled default is used. When there is no default, the order is passkey, then secure email, then the authenticator. Eight bad checks lock that method for 15 minutes.

People who already had an authenticator on when `migrations/0185_mfa_methods.sql` applied keep it, and it stays the default until they pick another enrolled method. That migration also marks those accounts as already past the first-sign-in offer. `0156` stays reserved. `0178` stays unused.

## Actions on the gate

These call `requireMajorStepUp`:

| Action | What it guards |
| --- | --- |
| `catalog.purge` | Purge one catalog. The account password is checked first (`confirmAccountPassword`). |
| `catalog.purge-unused` | Purge unused catalogs. The account password is checked first (`confirmAccountPassword`). |
| `company.export` | Export this company. The owner also types a password twice. That password packs the archive. |
| `company.restore` | Restore a saved export or an uploaded file. The archive password is still required. |
| `company.reset` | Reset this company. The password (typed twice) and the company name stay. When the gate is on, the authenticator code is not also required. |
| `company.sample-load` | Load the Sample family sample companies into shops 20000-20005. Software owner only. Idempotent. |
| `company.sample-remove` | Remove those sample shops. Software owner only. The person also types YES. Shops 10000 and 10001 are counted before and after and must not change. |
| `people.remove` | Remove these people. |
| `people.developer` | Turn the Developer flag on or off for one person. The grant scope is that person. Passkey first, then a secure email link, then the authenticator. |
| `section.remove` | Remove an estimate section that still has lines. The person also types the section name. An empty section does not use this gate. |
| `workbook.import` | Commit an estimating workbook import. One grant covers later chunks of the same batch for 30 minutes. |
| `assembly.blocks` | Apply assembly block names and MISC rates from an estimating sheet. Draft estimates recompute. |
| `workbook.history` | Remove old estimating-workbook history. Discarded, undone, and failed batches, and an older committed batch after its lists are retired. Parts and the current lists stay. |
| `parts.merge` | Merge duplicate catalog parts into the keeper and retire the duplicate. The person also types the keeper part number. |
| `contract.sign` | Sign one line on a contract review, or record parent-company approval. The grant scope is that review and that line. Passkey, secure email link, or authenticator. SMS is not offered. |
| `ai.grok` | Turn Grok on for this company. The grant scope is the company. Model and cap edits after that are audited and do not spend another grant. |
| `accounting.import` | Commit an accounting import. Upload, mapping, and preview do not spend a grant. The scope is the batch. |
| `directory.import` | Add or update people from a CSV or LDIF. The file is scanned first. The scope is the file hash. The file is not stored. |
| `shared.import` | Commit a shared import (the shop import desk). Upload, mapping, and preview do not spend a grant. The scope is the batch. `writeRow` in `src/lib/shared-import-modules.ts` runs only after this grant. |
| `system.import` | Add files to a system import, or load the sample business (Developer > Import). The scope is the import. Each file is virus-scanned before it is stored. See `docs/system-import.md`. |
| `shared.undo` | Undo one shared import. The scope is the batch. Discard of a staged file does not spend a grant. |
| `estimating.undo` | Undo one estimating workbook import. The scope is the batch. One grant covers the later chunks of that undo for 30 minutes. |
| `assembly.import` | Write assemblies from an accepted sheet. Preview does not spend a grant. The scope is the hash of that sheet. |
| `pricelist.submit` | Stage a price list. Preview does not spend a grant. The scope is the hash of that sheet. |
| `pricelist.decide` | Approve or reject one staged price list. The scope is that list. The midnight apply has no person, so it does not spend another grant. |
| `files.purge` | Permanently delete one job-file trash batch. The scope is that batch. |
| `files.restore` | Put one job-file trash batch back. The scope is that batch. |
| `files.retention` | Change how long this shop keeps job-file Trash. The scope is the shop. |
| `myfiles.purge` | Permanently delete one My Files item. The scope is that file. The office host also requires the one-time permit minted inside the grant. |
| `volume.retire` | Retire one volume record. The scope is that volume. The dataset stays. |
| `mail.repin` | Replace the pinned Proton Mail Bridge certificate (Mail settings > Re-pin certificate). The scope is the company. The admin reviews the fingerprints first; if Bridge shows another certificate by the commit, nothing is pinned. |
| `merge.approve` | Approve one pull request at its exact head commit (Diagnostics > Deploys > Approvals). Software owner account only. The scope is the pull request and that commit. CROK then posts the `crok/owner-approval` status on that commit. See `ops/owner-gates/README.md`. |
| `deploy.approve` | Approve one commit for staging or production (same tab). Software owner account only. The scope is the target and that commit. Production needs a staging approval and a healthy staging check for the same commit. See `docs/deploy-approvals.md`. |
| `cluster.membership` | Sign or revoke the CROK membership line on chosen Proxmox guests (Diagnostics > Cluster). Software owner only. The scope is the operation and the sorted guest list. The signing key is checked before the grant is spent. |
| `volume.restore` | Put one retired volume record back. The scope is that volume. |
| `attachment.delete` | Delete one estimate file. The scope is that estimate and that file. |
| `catalog.retire` | Hide one catalog. The scope is the catalog name. |
| `catalog.restore` | Bring one retired catalog back. The scope is the catalog name. |
| `catalog.duplicate-nocost` | Create a new price catalog from an existing one with every part at zero. The scope is the source name and the new name. Shared part costs are not read or copied. |
| `drawing.force-unlock` | Clear a check-out on one drawing. The scope is that drawing. |
| `drawing.delete` | Soft-delete one drawing or one revision. The scope is that drawing or revision. |
| `drawing.purge` | Purge drawing vault files under the retention rule, or Empty trash in the Library. The scope is the shop. Retention purge: a legal hold blocks the purge. Empty trash: it permanently removes only the drawings and folders in Trash, a held drawing stays in Trash, and the counts are audited. |
| `drawing.restore` | Bring back one soft-deleted drawing or revision. The scope is that drawing or revision. |
| `drawing.import` | Start a drawing import, or add more than one drawing file, or add a folder, from Add drawing. One file on its own does not spend a grant. Upload, column mapping, and the dry run do not spend a grant. The scope is the batch. Later files in that add do not ask again. |
| `drawing.import-undo` | Undo one drawing import batch. The scope is the batch. This removes the drawings and revisions that batch added. |
| `drawing.structure` | Move or rename a vault folder that holds drawings, delete a folder, template, property, or lifecycle state, or move a drawing to a lifecycle state. The scope is that folder, template, property, state, or drawing. |
| `drawing.settings` | Change vault settings, a legal hold, or the title-block map. The scope is the shop, or `title-block` for the map. |
| `manufacture.bom-import` | Copy kit lines onto work orders from a job, an estimate, or a shell. The scope is that send. |
| `manufacture.bom-delete` | Delete the kit lines on one work order in one action. The scope is that work order. One line removed from its row does not spend a grant. |

A grant matches one action and one scope, lasts 10 minutes, and is single use. The workbook hold and the estimating-undo hold are the exceptions in the table.

Opening job-file Trash still hard-deletes batches past the retention window. That write has no person, so it does not spend a grant. Each deleted batch is written to `job_trash_purge_audit`. The daily My Files timer (`purgeAll` in `scripts/office-session.js`) is the same kind of job: it removes trash older than its window as `system` and writes the cubby audit log. It does not accept a permit. Delete forever on the screen does.

## Enrollment

Shop accounts are not open self-signup. After the first authenticator enrollment on the sign-in screen, and once that device pass is verified, the same screen offers a passkey or a secure email link and a choice of default (`MfaMethodsPanel`, mode `offer` on `src/routes/mfa.tsx`). Continue records that the offer was answered.

My settings, then Security, has the same controls (`src/routes/me.settings.tsx`, mode `settings`). The default saves only after the selection changes.

The email confirm opens the existing signed-in `/mfa` screen. It is not a new public route.

## Where the gate is off

`requireMajorStepUp` returns without a grant only where login MFA is already off (`mfaRequiredForRequests` in `src/lib/auth/auth-mode.ts`):

- Demo: `CROK_DEMO_MODE=1`
- Auth off: `VITE_AUTH_ENABLED=false`
- Broker: `CROK_AUTH_MODE` is `broker`

Local mode, including an empty setting, keeps the gate on. Production local sign-in is not exempt. Demo also skips the authenticator screen and this offer.

Company reset still checks the authenticator code when the gate is off. The flag that skips that older code check is set only after the default-method gate has already accepted the action.

## What the server must have

A passkey's relying party id is the hostname of the ceremony origin, and the expected origin is that origin. The ceremony reads the current request origin. When that origin cannot be read, it uses `CROK_PUBLIC_URL`, then `BETTER_AUTH_URL` (`publicOrigin`). Set both to the public https address the browser uses. The ceremony accepts https, or http only for localhost, 127.0.0.1, and ::1. A URL with a username or password is refused.

A secure email link uses `CROK_PUBLIC_URL`, then `BETTER_AUTH_URL`, and refuses unless that origin uses https. It also refuses unless system mail is real SMTP: saved system-mail settings with a host and a from address, or `SYSTEM_SMTP_HOST` together with `SYSTEM_MAIL_FROM`. Console mail and mail that is not set up both refuse, and the person uses a passkey or the authenticator. A failed send does not leave the challenge in place.

`crok setup proxy` writes both public URL names. The settings tables are in `docs/self-host.md` and `docs/self-host-prod.md`.
