# Local AI for controlled data

Design for a CROK-native assistant that can read scanned documents and files and still be fit for government and military work. This is a design, not an implementation. It starts from main `f227247`.

the owner asked for private ingestion, security, and ISO compliance, and for support of government and military work. This document assumes:

- ISO/IEC 27001 (Annex A as the control catalogue)
- NIST SP 800-171 Rev 2, for CUI
- CMMC 2.0 Level 2, which assesses those 800-171 practices
- DFARS 252.204-7012 (safeguarding CUI and reporting cyber incidents)
- possible ITAR or EAR export-controlled technical data

the owner may correct the set. ITAR and CUI are different regimes. A file can be one, the other, or both. The labels below keep them separate so a later correction does not require a new pipeline.

Nothing in this document is a certification claim. Section 10 is the list of work that code cannot finish.

## What exists today

Two model pipes, plus a helper that never calls a model.

| Pipe | What it does | Where |
| --- | --- | --- |
| AnythingLLM button | Signed-in user on `/apps` gets a one-time SSO link into a private workspace on the GPU container (`ai.crok.us.com`). CROK does not send shop data. | `src/routes/apps.index.tsx`, `src/lib/local-ai.ts`, `src/lib/local-ai-core.ts` |
| Node Ollama client | The only Node caller. POST JSON to `OLLAMA_URL` or `LOCAL_AI_URL`. Allowlisted paths only. In-process queue plus a Postgres advisory lock. No screen calls it, and `deferOllama` has no producer. No `Authorization` header and no streaming. | `src/lib/ollama.ts`, `src/lib/ai-limit.ts`, `src/lib/ai-lock.ts`, `src/lib/job-queue.ts`, `scripts/job-tasks.mjs` |
| GPU gateway | Front door for the one 4090. Interactive traffic is forwarded. Batch waits. Remote callers need a bearer. `GATEWAY_TOKEN` is caller `default`. `LOCAL_AI_GATEWAY_TOKENS` is one `name=token` pair per holder (`prod`, `staging`, `coder`). The journal logs the caller name and does not log the token. Admin paths (`/api/pull`, `/api/delete`, …) are localhost only. Models must be in `GATEWAY_ALLOWED_MODELS`. llama-swap ids in `GATEWAY_LLAMASWAP_MODELS` are merged into `GET /allowlist` and translated to Ollama `/api/chat`. Chunked bodies are proxied, so a caller can stream. | `infra/gpu-gateway/gateway.py` |
| Receipts and bids | Machine token claims the oldest queued row in `documents`, with no `shop_id`, and sends it to a local model. `crok-gpu-receipt.py`, `crok-gpu-bid.py`, and `crok-gpu-push.sh` run on node1 from systemd timers (`crok-gpu-receipt.timer`, `crok-gpu-bid.timer`, `crok-gpu.timer`), not on the GPU container. | `src/lib/ingest.ts`, `src/routes/api/edgekit-queue.ts`, `src/routes/api/gpu-queue.ts`, `scripts/crok-gpu-receipt.py`, `scripts/crok-gpu-bid.py`, `scripts/crok-gpu-push.sh` |
| Kettle | Canned help. Not a model. | `src/components/crok-helper.tsx`, `src/lib/help/screen-help.ts` |
| Shop chat | People talking to people. Shop-scoped. Not a model. | `migrations/0018_chat.sql`, `src/lib/chat.ts` |

My Files (S-420) is each user's private cubby on `office.crok.us.com` (the office container, ZFS dataset `knox/cubby`, encrypted at rest). The browser uses a short-lived ticket. Bytes do not pass through the app host (`src/lib/cubby.ts`). Job files on the shelf (`shop_files` in `src/lib/shelf.ts`) are keyed by `user_id` and a document class (Record, Drawing, Procedure, Contract, Safety, External). That class is not a CUI or export-control label.

ClamAV is already the resume scanner: `CLAMAV_URL` or `CLAMD_SOCKET` (`src/lib/recruit-scan.server.ts`). Xero exists only as a CSV import format. `source_format` is stored on `acct_import_batches`, not on the accounts and invoices after they are committed (`src/lib/accounting-import-core.ts`).

There is no model-admin screen, no disk warning at 70% or block at 90%, no enabled-model table, no embeddings, and no retrieval.

## 1. Architecture

The assistant is a CROK screen, not a second product.

```text
browser (TLS)
    │  chat, upload, label
    ▼
CROK app  ── auth, shop, role, classification, audit
    │
    │  no model call until the row checks pass
    ▼
AI lane on the GPU container (no default route to the internet)
    ├── ClamAV
    ├── OCRmyPDF / Tesseract
    ├── local text extract (PDF, Office)
    └── Ollama, only through the GPU gateway
            └── Postgres + pgvector  (chunks, embeddings, chats, audit)
```

Inference, OCR, and embeddings stay on that lane. The containers have no default route and no DNS except the names of CROK, Postgres, ClamAV, and Ollama. A periodic check from Diagnostics fetches nothing; it only confirms the default route is absent. Updates of model weights and packages are an Owner pull from a recorded mirror, not a runtime download by the model.

Chat with history lives in CROK tables (`ai_threads`, `ai_messages`), scoped by `shop_id` and `user_id`. The model picker lists only rows in `ai_models` that an Owner or Admin has enabled. The gateway allowlist remains the hard ceiling: CROK cannot enable a model the gateway will refuse. The Node client must send the gateway bearer token. Today it does not, so the app host cannot safely call the GPU container.

Batch work (receipts, bids, embedding) keeps the gateway's batch lane and lease so it does not cut ahead of a person who is typing.

### AnythingLLM

Retire it for anything controlled. Isolate it until that retirement is done.

AnythingLLM keeps its own users, workspaces, and files. CROK's admin API key can list every workspace (`src/lib/local-ai-core.ts`). Chats never enter CROK's audit log. A default-role user can turn on AnythingLLM features that call the internet (web search, a hosted embedder) unless the container is sealed, and CROK cannot see that from the app. That breaks the rule that controlled data stays on local models, and it breaks the audit rule that every retrieval is logged for a named person.

Until the native assistant can answer from the same private files:

- Do not sync My Files, job files, receipts, bids, or any row labeled above Internal into AnythingLLM.
- Deny the AnythingLLM container a default route, the same as the AI lane.
- Leave the `/apps` button off for any shop that has CUI, SP-EXPT, ITAR, or EAR data.
- Then remove the button and the SSO code once native chat is on.

The kettle stays canned help. It is not a side door into the model.

## 2. Ingestion

One pipeline for an upload, a scan, a job file, and a My Files file the owner asks to index. Receipt photos that already have a vision pass can join at the "text is ready" step. They still get a `shop_id`, an ACL, and a label first.

1. **Accept.** The browser or the office host sends the bytes to the AI lane over TLS. The app host does not keep a second copy. My Files stay on the office container; the lane reads them with the same short-lived ticket the file browser uses, then drops the ticket.
2. **Malware.** ClamAV, the same contract as resumes (`src/lib/recruit-scan.server.ts`). Infected files are not extracted. The audit row says "rejected, malware" and the bytes are deleted.
3. **OCR, if the page has no text layer.** Recommend **OCRmyPDF with Tesseract** as the only document OCR. It is local, it writes a text layer per page, and it does not need a second ML runtime. **PaddleOCR** (already used as RapidOCR in `scripts/crok-modalix-receipt.py`) stays on the receipt-photo path, where a phone picture of a curled slip beats Tesseract. Do not use it to index controlled PDFs: two OCR stacks means two places to prove the binary and the data never left. No cloud OCR.
4. **Text extract, when the file already has text.** Poppler (or a local PDF library) for PDF. ZIP plus OOXML for `.docx`, `.xlsx`, and `.pptx`. LibreOffice headless, in the AI container only, for legacy `.doc` and `.xls`. Plain text and CSV as themselves. Strip scripts and hidden sheets from the text that is indexed. Record the extractor name and version on the document row.
5. **Chunk.** About 800 to 1,200 characters, with a small overlap, split on paragraph boundaries. Each chunk stores page or slide number and the source byte range.
6. **Embed.** `POST /api/embed` through the gateway, batch lane, model from the enabled list. One embedding model per shop at a time. Changing it re-embeds that shop and deletes the old vectors in the same transaction.
7. **Store.** Postgres with the `pgvector` extension. The extension runs in the same database cluster as CROK, on the encrypted volume. It is not a separate vector service.

Every chunk row carries:

| Column | Meaning |
| --- | --- |
| `shop_id` | Shop that owns the source. Never null. |
| `owner_user_id` | User who owns the file. For My Files this is the only reader. |
| `source_kind` | `my_files`, `job_file`, `shelf`, `receipt`, `bid`, `upload` |
| `source_id` | Id in that store |
| `acl` | Copy of the file's readers at index time: owner-only, or the job's role rule. Re-checked at query time; this column is not a grant. |
| `classification` | Label from section 4 |
| `xero_sourced` | True when the text came from a Xero import. Those chunks are never written. The column exists so a bad row is visible. |

Deleting the file, emptying trash, or revoking a reader's access deletes that reader's chunks and embeddings in the same transaction as the file change. A purge job retries any row whose delete failed. Embeddings are not kept "for quality" after the file is gone.

## 3. Privacy and access

Retrieval uses the same decision as the file browser, at query time, twice.

1. **Row-level security.** The request sets `crok.shop_id` and `crok.user_id` with `SET LOCAL` from the server session, never from the browser. Policies on `ai_chunks`, `ai_documents`, `ai_threads`, and `ai_messages`:
   - `shop_id` equals `crok.shop_id`
   - and either the chunk is shop-visible under the file's ACL, or `owner_user_id` equals `crok.user_id`
2. **Application check.** Before a chunk is placed in a prompt, CROK calls the same function the file browser uses for that source. My Files (`src/lib/cubby.ts`) stay owner-only even if a label says Internal. A job file the user cannot open is not retrieved. RLS is the backstop. The app check is the rule people can read.

A prompt is built from chunks that survived both checks. The model is not given a database role that can see other shops.

No cross-shop and no cross-user leakage. Tests that must exist before the feature is called done:

- User A in shop 1 cannot retrieve shop 2's chunk by id, by search, or by asking the model about a phrase that exists only in shop 2.
- User A cannot retrieve user B's My Files chunk in the same shop, including after A is made Admin.
- After delete or revoke, the chunk id is gone and a query no longer returns that text.
- A bid or receipt claim for shop 1 does not read or update a shop 2 row (see section 7).
- A model call for a CUI or export-controlled chunk is refused if the chosen model is not on the local allowlist.
- The AnythingLLM button does not appear for a shop that holds a controlled label.

The app database role used by the assistant cannot `BYPASSRLS`. A migration test fails if that privilege appears.

## 4. Classification

Set on upload or on the folder. A new file inherits the folder's label. The user may raise a label. Only an Owner or Admin may lower one, and that action is audited.

| Label | Who may use it in the assistant | Models |
| --- | --- | --- |
| Public | Anyone in the shop who can open the file | Local only, still. No hosted model. |
| Internal | Same as the file browser | Local only |
| CUI | People the file ACL allows, and who are cleared for CUI on that contract (a shop flag plus a per-user grant) | Local only |
| CUI//SP-EXPT | CUI rules, plus the user is marked a US person | Local only |
| ITAR | US person, and the file ACL allows them | Local only |
| EAR | The user is allowed for that ECCN (a grant, not a guess) | Local only |

`CUI//SP-EXPT` is a CUI specified marking (export-controlled CUI). ITAR is a separate statute. They are two labels so a file is not quietly treated as only one of them.

The US-person flag is set by an Owner from evidence the company keeps (I-9 or the equivalent the contract names). The user does not tick it themselves. The software enforces the flag. It does not verify citizenship.

**Xero.** Xero's terms forbid sending their data into a model. On import, stamp every committed account, party, bill, invoice, and journal line that came from a batch with `source_format = 'xero'`. The stamp points at `acct_import_batches.id`. The ingestion job refuses those rows. Opening-balance journals already point at `import:<batch id>`; the stamp makes the other committed rows as easy to exclude. A test inserts a Xero batch and asserts no `ai_chunks` row is created from it.

Controlled bytes and chunks are not copied into AnythingLLM, logs that leave the AI lane, or a support bundle.

## 5. Crypto and keys

**At rest.** My Files already sit on encrypted ZFS (`knox/cubby`). Postgres for chunks, chats, and the audit log uses an encrypted volume on the same standard (ZFS encryption or the host's full-disk encryption). That is the control that actually covers embeddings, which have to sit in the clear inside the database in order to be searched.

On top of the volume, each shop has a data key for the chunk *text*. The key is a random 256-bit DEK. It is stored only as a wrapped blob. The wrapping key (KEK) lives in `/etc/crok/keys` on the database host, mode `600`, owner root, or in a TPM-backed key when the host has one. The app never sees the KEK. A shop offboarding job destroys that shop's DEK and then deletes the rows, so a leftover backup of the rows is not readable without the key. Backups of the key store are a separate, access-controlled copy, not the database backup.

Honest limit: pgvector cannot search ciphertext. Embeddings stay on the encrypted volume but are not column-encrypted. They can leak topic information to anyone who can read the database files and the volume key. Treat database-host access as access to CUI.

**In transit.** TLS on every hop: browser to CROK, CROK to the gateway (`GATEWAY_TLS_LISTEN` already exists), CROK to Postgres, CROK to ClamAV, the office host to the cubby. The gateway's plain listener binds to loopback only. `OLLAMA_URL` on a non-loopback address without TLS is a failed deploy check.

**FIPS 140.** FIPS applies to the cryptographic modules (TLS, disk encryption, key wrap), not to the neural net. Ollama, Tesseract, and pgvector will not be FIPS-validated modules. Say that plainly in the SSP.

What is feasible:

- **RHEL, Rocky, or Alma.** `fips-mode-setup --enable` uses the vendor's validated OpenSSL and kernel crypto. This is the practical host for the AI lane and Postgres if a contract requires FIPS.
- **Debian or Ubuntu.** Stock OpenSSL is not a validated module. Ubuntu Pro can install Ubuntu's FIPS packages. Stock Debian has no supported FIPS mode. Do not claim FIPS on the current Debian-family images without that extra product and a version pin that matches a validated certificate.

Node and Python must link the system OpenSSL. A binary that ships its own TLS stack is out of FIPS mode even when the OS is in it. The deploy check records `openssl version` and whether FIPS mode is on, and the SSP maps that build to the certificate number. CROK does not pick the certificate. The OS vendor does.

## 6. Audit

One append-only log, `ai_audit`, in the same database, on the encrypted volume.

The application role may `INSERT` and `SELECT`. It may not `UPDATE` or `DELETE`. A trigger rejects those, and a nightly job compares the table to a hash chain (each row stores the hash of the previous row). A break is a Diagnostics fault for the Owner. Export for an assessor is a signed JSON or CSV of a date range, produced by an Owner, and itself audited.

Each row records: time, shop, user, action (`ingest`, `reject_malware`, `query`, `retrieve`, `delete`, `revoke`, `model_enable`, `model_disable`, `label_change`), source id, classification, model id, and the chunk ids that were put in the prompt. The query text is stored. The model's full answer is stored in `ai_messages`, not duplicated in the audit row. Chunk ids are enough to reconstruct what the model was allowed to see.

Retention is a company decision (800-171 AU-11). The software default is one year online, then export to the encrypted backup, kept for the contract life. DFARS 7012's 72-hour report to the DoD is a procedure that reads this log. The software does not file that report.

### Control map

This is a map so an SSP author can find the software. It is not the assessment.

| Control | What this design covers | What it does not |
| --- | --- | --- |
| 800-171 AC (3.1) | Shop and owner RLS, file-browser check at query time, US-person and CUI grants, My Files owner-only | Account provisioning process, review of accounts |
| 800-171 AU (3.3) | Append-only log of ingest, query, chunks, model changes; export | Who reviews the log, and how often; clock sync is an OS control |
| 800-171 IA (3.5) | Reuses CROK sign-in (password plus authenticator) | MFA for the gateway host, replay of stolen tickets |
| 800-171 MP (3.8) | Encrypted volumes, DEK destruction on offboarding, malware scan before index | Media sanitization procedure, paper |
| 800-171 SC (3.13) | TLS everywhere, local-only models, no egress from the AI lane, FIPS mode when the host has it | Boundary diagram, CUI flow outside CROK |
| 800-171 SI (3.14) | ClamAV before extract, flaw in the form of a failed hash chain | Patch SLAs, spam |
| ISO 27001 A.5 | Label set, Xero exclusion, AnythingLLM banned for controlled data | Policies as documents |
| ISO 27001 A.8 | Chunk ACL, RLS, owner-only cubby, delete on revoke | Asset inventory of the GPU host |
| ISO 27001 A.8.24 / cryptography | Volume encryption, wrapped DEKs, TLS | Key ceremony minutes |

800-171 families not touched by this design (AT, CM, CP, IR, MA, PE, PS, RA, CA, and most of IA beyond the existing sign-in) are called out in section 10.

## 7. Receipt and bid queues

Today `documents` has `user_id` and no `shop_id`. `claimGpuQueue` and the receipt claim take the oldest `queued` row in the whole table. `readGpuBidFile` loads a file by id alone. A worker with `INGEST_TOKEN` can read every shop's packets, and a completed job is not tied to the shop that owned it (`src/lib/ingest.ts`).

Fix, before any controlled file is queued:

1. Add `shop_id text not null` to `documents`, backfilled from the uploading user's shop. Refuse a new row without it.
2. Claim with `FOR UPDATE SKIP LOCKED` and return `shop_id` on the job. One row, one shop, one model call. Never concatenate two shops into one prompt.
3. `completeGpuJob`, `markGpuProgress`, and `readGpuBidFile` update or read only `id` **and** `shop_id` from that claim. A mismatched shop is a 404 and an audit row.
4. The user's list and any retry stay `user_id` plus `shop_id`, matching the screen.
5. The worker token remains a machine credential. Every claim and complete writes `ai_audit` with that `shop_id`. The shared GPU may still drain every shop; it may not mix them.

## 8. Build plan

Each step is one PR. Sizes are how much of the system moves, not a schedule.

| Step | PR | Size |
| --- | --- | --- |
| 0 | This design | Docs only |
| 1 | `shop_id` on `documents`, claim and complete scoped as in section 7, tests from section 3 | Small |
| 2 | Classification on folders and uploads. Xero stamp on committed rows. Ingest refuses `xero` and refuses a missing label | Small |
| 3 | `ai_threads` / `ai_messages`, enabled-model table, gateway bearer token on `ollamaRequest`, chat screen, no retrieval yet | Small |
| 4 | `ai_audit` append-only, hash chain, Owner export | Small |
| 5 | Ingest lane: ClamAV, OCRmyPDF/Tesseract, Office extract, chunk, embed, pgvector, ACL columns. No chat retrieval yet | Medium |
| 6 | Query-time retrieval: RLS plus the file-browser check, delete and revoke wipe chunks, leakage tests | Medium |
| 7 | US-person flag, CUI grant, label ceiling on the model call. Hide AnythingLLM when a shop holds controlled data | Small |
| 8 | Per-user and per-shop daily caps on top of the existing global queue | Small |
| 9 | Per-shop DEK for chunk text, loopback-only plain Ollama, deploy check for TLS and FIPS mode | Medium |
| 10 | Index My Files from the cubby with the owner's ticket. Job files the same way | Medium, because the bytes live on the office container |
| 11 | Model install and remove for Owner/Admin, with a disk warning at 70% and a hard stop at 90%. Needs a new authenticated admin path: the gateway refuses remote `/api/pull` and `/api/delete` today | Medium, and not required for the assistant to be useful |

Steps 1 through 4 can ship to a shop that has no CUI. Do not index a controlled file before step 6 is in. Do not point a controlled shop at AnythingLLM after step 7.

## 9. What code will not satisfy

An assessor will still need the following from the company. Software can leave a hook or a log. It cannot be the control.

- Written policies, an SSP, and a POA&M. CMMC Level 2 is assessed by a C3PAO against 800-171. CROK cannot award that.
- DFARS 252.204-7012 incident reporting (72 hours to the DoD), including who is on the phone and which contract numbers are in scope.
- A CUI boundary diagram and a list of every system that holds CUI, including the GPU host, the office host, backups, and laptops.
- Physical security of node1, the GPU container, and the office container: locks, visitors, cameras, and who can pull a disk.
- Personnel: background decisions the contract requires, US-person evidence, training records, and who may lower a classification label.
- ITAR registration and licensing with DDTC, and EAR classification, if those labels are used. A flag in a database is not a license.
- Marking and handling of paper, email that leaves CROK, and subcontractors. Flow-down is a contract act.
- Patch and vulnerability SLAs, backup restore tests, and clock synchronization.
- A key ceremony for the KEK, and a record of who can read `/etc/crok/keys`.
- Media sanitization when a disk leaves the rack.
- Choosing a FIPS certificate and keeping the OS on that validated build. Section 5 says what the host can and cannot do.
- Proving that Ollama, Tesseract, and pgvector are acceptable on the boundary. They are not FIPS modules. The SSP has to say so and describe the compensating control (encrypted volume, no egress, access control).
- Third-party ISO 27001 certification, if a customer asks for the certificate rather than a control map.

FedRAMP is not what DFARS 252.204-7012 requires of a contractor's own enclave. Do not spend the next PRs chasing it unless a contract says otherwise.
