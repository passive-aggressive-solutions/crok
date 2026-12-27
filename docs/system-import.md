# System import

Diagnostics → Deploys → Developer → **Import**. An owner brings in the material a business runs on today, answers a short interview, and gets a reviewable model of the business. An approved model becomes structured task records that the coder desk can run.

Reading is the Diagnostics seat. Changes are the software owner, IT admin, and developer (the same rule as the coder desk). A business owner seat is read-only.

## Steps

1. **New import.** Name it. Nothing is stored yet beyond the name.
2. **Add files.** Spreadsheets (xlsx, xlsm, xls, ods), CSV or TSV exports, and text notes (txt, md, json). Up to 12 files per add, 10 MB each, 40 MB per import. Adding files is a major import: it asks for the person's default step-up method (passkey first, then a secure email link, then the authenticator; never a text message). The grant is `system.import`, scoped to the import, and it is spent in the same transaction as the insert. Every file is virus-scanned (`requireCleanUpload`) before it is stored. A file that does not scan clean is not saved, and nothing from that add is kept. The same bytes added twice are kept once.
   **Load the sample business** does the same with a made-up mobile pet grooming business (`src/lib/system-import-sample.ts`), including filled-in interview answers. Nothing in it is real.
3. **Interview.** Seven questions: what the business does, what it keeps track of, how the work flows, who does what, which numbers it works out, what is slow today, and how much the coder may do before review. One Save for the form.
4. **Business model.** *Analyze with the local model* sends the answers and a bounded excerpt of each file (header rows, a few sample rows, and spreadsheet formulas) to this shop's default local model through the local gateway (`OLLAMA_URL`). Grok and hosted models are never used here; `assertLocalModelId` refuses them even if one were picked. When the local model is off or answers something unusable, the rules analysis runs instead and the model says so. The model lists entities with their fields, workflows with ordered steps and roles, roles with duties, calculations (from the interview and from spreadsheet formulas, with the sheet and cell), an autonomy level, and open questions. Each analysis is a new version. **Approve** the version you reviewed.
5. **Task records.** *Build task records* breaks the approved model into records in build order: one per entity (data and a list/edit screen), one per calculation (a pure function with a parity test against the source sheet when there is one), and one per workflow (a tabbed step screen). Each record has a goal, the only file areas the coder may change (under `src/modules/imported/<business>/`), acceptance criteria, an expected risk (low, medium, high), an **autonomy category** (cosmetic, data-model, calculation, workflow, integration), an approval-required flag (always on for now), and the records it builds on. **Approve** a record, then **Send to the coder**: it becomes a normal coder job with the record rendered as the task text, and the record keeps the job id.

A rebuild replaces records that were not sent yet and keeps the ones that were.

## Storage

Tables from `migrations/0283_system_import.sql`: `system_imports`, `system_import_files` (the scanned bytes, a hash, and the excerpt), `system_import_models`, `system_import_tasks`, and `system_import_events` (who did what, in order). Rows and files never expire, and nothing deletes them on a timer. All five tables force row security with the install policy (`crok.install_scope = 'on'`), so a shop transaction cannot read them. They are install desk data and stay out of the company export, like `coder_jobs`.

## Autonomy levels

`autonomy_category` and `approval_required` on each task record are the hook for coder autonomy levels. A later change maps a category to what the coder may do on its own. Until then, every record needs approval before it is sent, and the coder desk's own merge gate still applies to every pull request.

## Not yet

- The decomposition is rule-based. A local-model pass that refines the records is a follow-up.
- The coder runner reads the file areas from the task text. Enforcing them as the per-job allow list in the runner is a follow-up.
- A calculation parity check against the uploaded sheet runs in the coder's tests, not on this screen.
