# Unified files

My Files is the file browser every module will use. This note is the inventory, the shared adapter, the permission map, and the order later changes follow. No migration. `0246` and `0247` stay reserved.

The built-in module levels are `none`, `view`, `edit`, and `admin`. In this note, read means `view`.

## What is shared

`FileBrowser` (`src/components/file-browser.tsx`) draws the tree, the toolbar, the list and the grid, search chrome from the caller, the right-click menu, and drag-and-drop. `src/lib/file-browser-core.ts` is the selection, sort, and which buttons light up.

`src/lib/file-module.ts` is the adapter contract:

| Method | What it does |
| --- | --- |
| `list` | Folders and files for the current place, including search. |
| `read` | Preview or download bytes. |
| `write` | Upload or create. |
| `rename` | Rename a file or a folder. |
| `move` | Cut, paste, or drop into a folder. |
| `copy` | Paste a copy. A module omits this when a copy is not a real operation. |
| `trash` | Move to Trash. |
| `restore` | Put a trashed row back. |
| `delete` | Permanent delete. |

Optional: extra columns, extra actions, and a status map (`FileMark`: words, a tone, an icon, and a solid or quiet fill). The browser does not name Released or Checked out. The module does. A solid chip fills with the shop token (`ok`, `assist`, `warn`, `danger`, `muted`, `primary`) and uses the button text, which stays readable on every palette. A quiet mark is dim text. The icon sits with the words, so the state is never color alone. Color-blind safe, on Workspace → Appearance, remaps those tokens and stripes a tinted row. It follows the person onto a split page and a pop-out.

Toolbar buttons stay on screen and go dim when the level cannot use them. Menu rows for those actions are left out.

## Permission map

Enforced on the server. The screen only hides or dims.

| Level | Files |
| --- | --- |
| `none` | The module's files stay hidden. The API returns the module-gate body, `{ status: 404, error: "not_found" }`. |
| `view` (read) | Browse, search, preview, download. Upload, rename, move, copy, trash, and delete return 403. |
| `edit` | View, plus new folder, upload, rename, cut, paste, move, check-out and check-in, and move to Trash. Permanent delete, empty Trash, restore, and force-unlock return 403. |
| `admin` | Edit, plus restore, empty Trash, permanent delete, force-unlock, and folder settings. |

Permanent delete, empty Trash, and force-unlock ask for a fresh step-up with the person's default method (passkey first, authenticator allowed, no SMS). That is the existing major step-up. A folder that already holds drawings still asks for the existing `drawing.structure` step-up before a rename or a move.

My Files is not a module grant. The signed-in person is the only reader, so that adapter is `admin` for their own cubby. Delete forever still asks for step-up.

## Inventory

| Surface | Where it lives | On the shared browser |
| --- | --- | --- |
| My Files | `/me/files`, `src/components/my-files.tsx`, `src/lib/cubby.ts`, `src/lib/my-files-adapter.ts`. Private cubby on the office host. Header, meter, search, toolbar, tree, list or grid. | Yes. Behavior unchanged. |
| Engineering drawing vault | `/engineering`, Drawings tab, `src/components/vault-files.tsx`, `src/lib/engineering/vault-browser.ts`. Folders in `drawing_folders`. Files are drawings. Extra columns Rev and Status. Extra actions Check out, Check in, Revisions. | Yes, this change. |
| Job files | Job desk, `src/components/job-explorer.tsx`, `field_files` / `field_folders`. Already calls `FileBrowser`. Check-out stays a job rule. | Later. One change, the job adapter only. |
| Feedback attachments | `src/components/feedback-files.tsx`, `feedback_files`, `/api/feedback-file`. | Later. |
| Receipts | Approvals and expense, `/api/approval-file`. A receipt is one file on a claim, not a folder tree. | Later. |
| Contract review and CRM documents | `src/lib/contract-review-file.ts`, CRM desk documents. | Later. |
| Careers and recruit | `recruit_file`, `seeker_file`, the careers host. Applicant files stay on the recruit record. | Later. |
| Shop drop (`files.crok.us.com`) | `src/lib/knox-drop.ts`. The scanner drop, not a person's cubby. | Later. Not a second My Files. |
| Office apps | Spreadsheet, document, presentation, PDF. A blank opens in My Files; the CROK file picker opens from and saves to My Files and job folders (`docs/office-apps.md`). Job saves use the scanned job files path. | My Files and job folders. |
| Module storage volumes | `/storage`, `src/components/module-storage.tsx`. Volumes, quotas, snapshots. Not a file list. | Out of this browser. Settings stay on Storage. |
| Chat, software library, purchasing documents, logos, estimating uploads, AI library | Their own tables and routes (`chat_attachment`, `software_file`, `purchase_documents`, `print_logos`, `accreditation_logos`, estimating sessions, `ai_documents`). | Later, one module each, and only where a person browses files. |

## Vault rules that stay

The server still accepts the vault's file types, keeps locks, writes revisions, expires a check-out, and writes the audit row. Check-out, check-in, force-unlock, and purge still go through the existing functions. Moving a drawing to Trash, including a folder whose own subtree still holds drawings, asks every person for the drawing.delete step-up. The confirm shows that prompt. An empty folder, including Customers, Product lines, and Disciplines from the first open, moves to Trash with no step-up. Admin restore, empty Trash (the existing purge), and force-unlock still require a fresh step-up. Those names are rows in `drawing_folders`, not a disciplines list. Deleting a folder also moves that folder's own subfolders and drawings to Trash. A checked-out drawing blocks the delete, and the confirm lists only the selection. The live tree query leaves out a folder once `deleted_at` is set. Admin restore of that folder uses the drawing restore step-up. Copy stays dim: a drawing number is unique, so paste moves the record and does not mint a second drawing.

Status colors, from the vault adapter:

| State | Tone | Shown with |
| --- | --- | --- |
| Released | Solid `ok` | Green chip, check icon, and the word Released |
| Checked out by you | Solid `assist` | Blue chip, person icon, and "Checked out by you". The row has a blue edge. |
| Checked out by someone else | Solid `warn` | Amber chip, people icon, and their name. The row has an amber edge. |
| Locked, or an overdue check-out | Solid `danger` | Red chip, lock icon, and Locked or Overdue. The row has a red edge. |
| Draft or WIP | Solid `muted` | Gray chip, pencil icon, and Draft or WIP |
| Superseded or obsolete | Quiet `muted` | The whole row is dim text. No strikethrough. The rev chip is quiet. |
| Current revision | Solid `primary` | Accent rev chip. An older rev is the quiet chip. |

A folder that holds a drawing checked out by you shows a blue You chip. `.dwg` uses the primary file icon. The type column still says DWG file. The Key control lists the tones.

## Rollout

1. My Files on `FileBrowser` (already, kept).
2. Engineering drawing vault (this change).
3. Job files.
4. Feedback attachments.
5. Receipts.
6. Contract review and CRM documents.
7. Careers and recruit files.
8. Shop drop at `files.crok.us.com`, if that drop grows a browser.
9. Chat attachments, software library, and the remaining single-file uploads, one module each.

Storage volumes stay on the Storage screen.
