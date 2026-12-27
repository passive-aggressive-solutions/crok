# Module API

A company should be able to run one CROK module, or a few, without taking the whole suite. Estimating alone, Recruit alone, or Time together with Jobs are the examples. This page is the design for that.

The read-only Estimating routes are in the app, under `/api/v1/estimating/`. `0265_estimate_company.sql` adds a company column and fills it only when the company is clean. Every other row stays as it was and is listed, with its id, in `estimate_shop_backfill_report`. `0266_api_core.sql` holds the key, the per-company switch, and the audit log. Estimating writes, OAuth, and webhook delivery are still later cuts. The event names for that delivery stay the Dec 4 list.

The app already answers private HTTP routes under `src/routes/api/` for sign-in, file download, and scheduled jobs. Those stay as they are. The new surface is a versioned module API on the same self-hosted install. Nothing in front of it is a paid gateway.

## What a company can turn on

Each module below is one product a company can enable. Shared pieces (sign-in, the company, and the people directory) are not sold on their own. They come with whatever the company turns on.

Today the Company Modules screen stores one status per module for the whole install (`company_module`, migration `0047`). That status is Live, Beta, In progress, Planned, or Hidden. It has no company id. It changes how the menu looks. It is not a purchase switch, and the company archive leaves that table out on purpose.

The new switch is different. It is one row per company per module. An existing company starts with every module that is Live or Beta today still on, so an upgrade does not turn anything off. An Owner or Admin can turn a module off. Me stays on: it is each person's home, not a product. CROKPIT (people, roles, and this switch) stays available to the Owner and is not a module a company buys. Local AI, Diagnostics, and Infrastructure are not sold through this API. Manufacture and Engineering are not built, so they have no API.

A call with no credential gets **401**, including from the shop LAN. A call for a module this company has turned off gets **404**, the same body as a path that does not exist, so the answer does not list what the company bought. The audit row still records that the module was off. A call for a module that is on, where this key may read but not write, gets **403**.

A turned-off module is also hidden from that company's menu. The status is the words On and Off, not a color by itself. Me stays on the menu. CROKPIT stays on the menu for the Owner. Sandbox (`storage`) stays on the menu because its built-in status is locked; the API still returns 404 when that company's entitlement is off.

| Module | What it holds | What it needs | When it gets an API |
| --- | --- | --- | --- |
| Me | Home, inbox, personal files, settings | Sign-in | No API. It is personal. |
| CROKPIT | People, roles, the module switch, company settings | Sign-in | Phase 1, and only so an Owner can manage keys and the switch. Not a product by itself. |
| Estimating | Bids, revisions, parts, assemblies, terms, score cards, tax | People, and a customer name on the estimate | Phase 1. This is the pilot. |
| Jobs | Jobs, folders, cost codes, the copy of a won estimate | People. Estimating, when a bid is copied onto a job | Phase 2, with Time |
| Time | Time entered on a job's cost codes | Jobs and people | Phase 2, with Jobs. Time alone is not a product. |
| Recruit | Openings, hiring stages, candidates, interviews | People | Phase 3. The hiring rows already belong to one company. |
| Purchasing | Vendor quotes, the purchase order, receipts, close | Jobs. Approvals, because Purchasing does not approve | Phase 4, with Expense and Approvals |
| Expense | Receipts and how they are coded | Jobs and Approvals | Phase 4 |
| Approvals | Timesheets, expenses, and purchases waiting for a yes | The module being approved | Rides along with Time, Expense, and Purchasing. Not sold alone. |
| Account | Books, job cost, bills, invoices, tax, import | Jobs | Phase 5, with Reports |
| Reports | Saved shop reports | Whichever modules the report reads | Phase 5 |
| CRM | Contacts before a bid | People | A customer name on the estimate is enough for Phase 1. The full contact history waits until a company buys CRM. |
| Labor | Who is assigned to a job, and how full the shop is | Jobs and people | Phase 6 |
| Surveys | Questions for the shop | People | Phase 6 |
| Banners | Notices across the top of the app | People | Phase 6 |
| Sandbox | Shared file drops | People | Phase 6. The menu treats it as always on today. The switch can turn the API off. |
| Apps, Chat, Mail, Software, Windows | Desk tools | People. Mail also holds provider secrets | Phase 7. Secrets and call media are not part of a list response. |
| Manufacture, Engineering | Not built | — | No API until the module exists. |
| Local AI, Diagnostics, Infrastructure | Shop-server tools and host health | The install | No external API. |

Estimating is the pilot because it is the center of the product. The first release proves the key, the switch, the company wall, and a bid. Recruit waits. A company can still hire in the app. The hiring API is phase 3, after Jobs and Time, because those two follow a won bid and Time is not useful without Jobs. Purchasing, Expense, and Approvals stay together. Account and Reports stay together.

The public careers site stays public. It is the existing careers host, not this API. The shared job-board cache is not one company's data and is not on `/api/v1/recruit`. Applicant sign-in stays a separate door. Phase 3 does not move that host onto this API.

## How a call works

Calls look like this:

`GET /api/v1/estimating/estimates?status=estimate`

`GET /api/v1/estimating/estimates/{id}/totals`

The version is in the path. A breaking change is `/api/v2`. Version 1 stays up until a later decision names a retirement date. The registry id for this module stays `estimate` (`MODULE_REGISTRY` in `src/lib/modules.ts`). The path segment is `estimating`. Keys, the switch, and the audit row use `estimate`. Other modules keep their registry id in the path (`job`, `time`, `recruit`, and the rest).

Lists are paged with a cursor, not a page number that shifts while someone is inserting rows. The default page is 50 rows. The ceiling is 100. Filters are a fixed set per list (for example status, or "changed since"). There is no general query language and no raw SQL from the caller.

A write that creates or changes a row sends an `Idempotency-Key` header. The same key and the same body, for one day, return the first answer again. The same key with a different body is rejected. A network retry must not open two estimates.

When something important happens, CROK can POST an event to an address the company registered. Delivery is at least once, through the worker the install already runs. The receiver uses the event id to ignore a duplicate. The phase 1 events are the ones named under Decided (Dec 4). Later phases add their own events. They do not replace these.

The description of every route is an OpenAPI file generated from the route definitions and committed in the repo. A test in the existing suite fails when that file drifts from the code. That test rides in the three test shards the suite already runs. It is not a new required check, and the workflow files stay as they are. This design does not add that file yet, because it does not add a route.

Every status the API returns is a word in the body (`draft`, `published`, `accepted`, `pending`, `approved`, `rejected`, `none`, `on`, `off`). A client must be able to tell the state without color.

## Who can call

Two credentials, both issued per company:

- An API key, sent as `Authorization: Bearer`.
- An OAuth client. The client id is public. The client secret is presented once at the token endpoint, in the body, and the access token that comes back is short-lived (15 minutes). There is no long-lived refresh token in the first release. A machine asks for a new access token when the old one expires.

Each credential names the modules it may touch, and whether it may read or also write. A read key that tries to write gets 403. A key for Estimating does not open Recruit, Jobs, or any other module.

The key and the client secret are stored as a hash. The plaintext is shown once, at creation, and is not written to a log or to the company archive. A short prefix is stored in the clear so the server can find the row, then the full value is compared in constant time. Rotation means creating a second credential, using both until the old one is revoked, then revoking. Revocation takes effect on the next call.

Only an Owner or an Admin can create, rotate, or revoke a credential, and only after the step-up check in `docs/mfa-step-up.md`. The same check applies to registering a webhook address, because that address receives company data. A shop role named developer cannot do this. The platform developer bypass that exists for a few screens does not exist for this API.

Each key has a rate ceiling, and each company has a second ceiling so one key cannot use the whole allowance. A call over the ceiling gets 429 and a `Retry-After` header. The starting point to tune in production, not a promise, is 300 reads and 60 writes per minute per key, and 1,000 reads and 200 writes per minute per company.

Every accepted and rejected call is appended to an audit log: company, credential id, module, method, the path template, and the status. The log does not store the key, the client secret, a query string, or a request body. Restore and reset do not delete it. That is the same idea as the local-AI access log.

A credential never travels in a URL. Not the key, not the client secret, not the step-up grant, not a webhook secret. Filters in the query string are search fields, not secrets.

Sign-in for people in the browser stays Better Auth, on the session cookie, with the authenticator pass the account already requires. The module API does not accept that cookie. A stolen browser session cannot call the API, and an API key cannot open a screen. The screens keep using their server functions.

Today's private routes may accept a device token or the cron secret. Those are install secrets. `/api/v1` does not accept them.

Nothing on `/api/v1` answers without a credential. A request from the LAN with no credential is 401, the same as a request from anywhere else.

## Deletes, imports, and restores

A write key is not enough for a major delete, import, or restore. Those actions already ask a person for a passkey, a secure email link, or the authenticator on the account. The grant matches one action and one scope, lasts 10 minutes, and is single use. A workbook import may keep one grant for later chunks of the same batch for 30 minutes. Catalog purge still asks for the account password first. The list and the rules are in `docs/mfa-step-up.md`.

A program cannot enroll a passkey and cannot read a mailbox. The path for that program is a grant a person approves ahead of the call:

1. An Owner signs in on a browser. The login authenticator pass has already happened. This grant does not replace it.
2. They name the action, the scope, the credential that may present the grant, and a lifetime no longer than the interactive grant (10 minutes, or 30 for a batch that already has a hold).
3. They approve with a passkey. User verification stays required: a PIN or a biometric, not a bare tap. The server checks that assertion the same way the interactive gate does.
4. The screen shows a grant id once. The program sends it in the `X-Crok-Step-Up` header. Company export already uses that header. It is not a query parameter.
5. The call must be from that credential, for that company, for that action and that scope, before the grant expires, once. A retry with the same idempotency key returns the first answer and does not ask for a second grant.
6. A credential cannot mint a grant. There is no machine method.

For catalog purge, the person types the account password on that same screen. The program never sees the password. The grant stands for both checks on that one action.

Secure email and the authenticator remain available when a person is at the keyboard. They are a poor fit for a headless call, because both need the person at the moment of the call. The pre-approved passkey grant is the headless path.

The actions already on the gate stay on it when they are reached through the API: catalog purge, company export, company restore, company reset, removing people, and committing an estimating workbook (`workbook.import`). Removing a section that still has lines is `section.remove`. Undoing a workbook import is `estimating.undo`. Applying assembly block names from a sheet is `assembly.blocks`. The four named follow-ups (accounting import, permanent file purge, directory import, shared import) join the same gate when those routes exist, not before.

Estimating rules that the API keeps even when a write key is otherwise allowed:

- An estimate cannot be deleted. There is no delete route for `projects`. Clone is how a second copy is made.
- Clone accepts only the typed word `YES`, matching `cloneConfirmOk` in `src/lib/estimate-clone-core.ts`. Any other text, including a lowercase yes, leaves the data unchanged.
- Removing a section accepts only `YES` in any case, matching `sectionRemoveConfirmed` in `src/lib/estimate-sections-core.ts`. Lines on that section move to the section that remains. Lines are not deleted. The only section that still has lines cannot be removed. When the section still has lines, `section.remove` also requires the step-up grant. An empty section does not use the grant.
- A major delete, import, or restore uses the pre-approved grant above. Catalog purge still asks for the account password first, on the person's screen.

## One company cannot see another

The company id comes from the credential. The caller does not send it, and a body or path that names another company is ignored for authority. A row that is not on this company is 404, including when the caller guesses a real id from somewhere else. A row whose company cannot be proven is also 404. The body matches a missing row.

The shop wall that already exists stays in force. People, recruiting openings, field jobs, and the other shop-scoped tables are read and written with that company's id. Where a table has row security, the request sets `crok.shop_id` for that transaction and a missing id matches nothing. The API does not use the platform-developer skip that a few screens allow. An Owner of company A is still only an Owner of company A.

Tests that must exist before a module's routes are called real:

- Two companies in the test database. A key for the first gets 404 for a row that belongs to the second, and the body is the same 404 as a missing row.
- A module that is off returns 404. A read key that writes returns 403. No credential returns 401, including when the request comes from loopback.
- A grant for a different credential, a used grant, and an expired grant leave the data unchanged.
- A route that reads the key or the grant from the URL fails the suite.
- New `/api/v1` routes are not added to the public allowlist. `src/lib/auth/auth-crawl.test.ts` already fails the suite when a new surface answers before sign-in. This API is not a new public exception.
- The OpenAPI file matches the routes.
- Each route names the tables it touches, and those tables are owned by that module, by the shared core, or by a module this route declares as a dependency. The ownership list is the export registry described in the appendix.
- An Estimating row with a null company column, an orphan parent, or a child whose `user_id` disagrees with the parent is 404 for every key.

## Company scoping for Estimating

The desk does not store a company column on an estimate today. `projects` has `user_id` and no `shop_id`. `resolveEstimateScope` in `src/lib/estimate-scope-core.ts` writes new shared estimates with `user_id` set to the shop id, and `created_by` set to the person. A caller with no estimate access still stores personal rows under their own user id. Older rows may still be stored under a person. The company archive infers a shop from `shop_id`, then from `user_id`, then from a foreign key (`src/lib/company-archive-core.ts`). Inference is not a stable wall. A person who sits in two shops, or who later moves, would make the same row look like it belongs to whichever seat is current. Phase 1 does not copy the platform-developer skip to paper over that.

Tax is not a table. It is columns on `projects` (`tax_pct`, default 8.25%, plus `tax_exempt`, `tax_scope`, `tax_material`, `tax_labor`). It is proven when the project is proven.

### What can already be proven

These Estimating tables already have `shop_id` (or, where noted, `company_id` used as the shop id). Phase 1 reads them with that column equal to the credential's company. They do not get a second column.

| Table | Column | How Phase 1 uses it |
| --- | --- | --- |
| `assembly_tab_labels` | `shop_id`, primary key | Tab labels. Migration `0186`. |
| `estimate_number_formats` | `shop_id`, row security | Number counters. Not an estimate body. |
| `estimate_section_images`, `estimate_note_attachments` | `shop_id` plus `project_id` | Image links. Phase 1 returns metadata only. |
| `shop_images` | `shop_id` | The image row those links point at. Metadata only. |
| `catalog_prices`, `catalog_sample_state`, `shop_catalogs` | `shop_id` | Catalog prices for this company. |
| `estimating_rates`, `hour_labor_links` | `shop_id` | Hour rates and which labor line a rate uses. |
| `list_tabs` | `shop_id` | List tab labels. |
| `price_lists` | `shop_id` | `price_list_rows` and `price_list_row_hours` hang off the list. Not a Phase 1 route. The hours table is `needsScope` in the exporter only because the exporter does not follow this chain. |
| `contract_reviews` | `shop_id` plus `project_id` | Not a Phase 1 route. Used only as a backfill witness. |
| `hour_types`, `part_hours` | `company_id` | The shop id under another name. Seeded from `parts.user_id` and `employees.shop_id` (`0189`). The exporter marks them `needsScope` because it looks for `shop_id` or `user_id`, not `company_id`. The API predicate is `company_id`. No new column, and no rename. |

### What a parent proves, after the project or the catalog root has a company

Once `projects.shop_id` is filled, a child is this company's when its parent project is this company's. Where the child also has `user_id`, that `user_id` must be null, equal to the project's `user_id`, or equal to the project's `shop_id`. A disagreement is not served and is not rewritten. The same rule applies through a chain: `estimate_signoffs` through `estimate_revisions`, `estimate_cost_rows` through `estimate_cost_blocks`, `bid_review_scores` through `bid_reviews`, `score_card_lines` through `score_cards`, `assembly_members` and `assembly_blocks` through `parts`, builder rows through `projects`.

Children proven that way, with no new column:

- On the estimate: `estimate_revisions`, `estimate_sections`, `line_items`, `estimate_signoffs`, `estimate_cost_blocks`, `estimate_cost_rows`, `attachments`, `part_lists`, `part_list_events`, `change_orders`, `schedule_items`, `bid_reviews`, `bid_review_scores`, and the `estimate_builder_*` tables. Schedule and the builder are not Phase 1 routes. Change orders are included in the totals read because the revised total adds them.
- `estimate_hour_rates` has `project_id` and no foreign key (`0201`). It is proven by a join to `projects.shop_id`. A rate whose project is missing is an orphan: not served, not deleted.
- `assembly_members` join `parts` on `component_id` and `assembly_id` with the same `user_id`. That is how a sub-part total is computed. The member row does not get its own company column.
- `bid_upload_chunks` has no user and no shop. It is proven only through `bid_uploads.shop_id`. The chunks are file bytes and are not a Phase 1 route.

### What needs a company column

These tables are roots. They have `user_id` and no `shop_id`, and a child cannot prove them:

| Table | Why it is a root |
| --- | --- |
| `projects` | The estimate. Every bid child hangs off it. |
| `parts` | Catalog parts and assemblies (`is_assembly`). Members hang off the part. |
| `terms_docs` | Terms are shop setup. An estimate only stores `terms_id`. |
| `score_cards` | Score card lines hang off the card. |
| `tab_items` | Labor and cost rows point at a tab item. |
| `print_logos` | The estimate stores `print_logo_id`. Metadata only in Phase 1. |
| `industry_types` | A score card stores `industry_id`. The industry row is per `user_id`. |
| `part_types` | The catalog type list is per `user_id`. |
| `bid_uploads` | The only parent of `bid_upload_chunks`. |

`0265` adds `shop_id text` to those nine tables. Nullable. No default. An empty string is not a company, and a default of `''` would look like one.

### Backfill rule

One set-based pass per table. No row-by-row loop, and no join that scans `parts` once per list row. That shape is what held a lock for more than 26 minutes in the first text of `0186`. The file sets `lock_timeout` to 5 seconds and `statement_timeout` to 10 minutes, local to the migrator's transaction. A lock wait rolls the file back and leaves the name unrecorded.

Known shop ids are the distinct trimmed `shop_id` values, excluding blank and `*`, from `employees`, `company`, `shop_roles`, `field_jobs`, `estimate_number_formats`, and `assembly_tab_labels`. The same set `0118` used for documents, plus the two Estimating tables that already key by shop.

Fill only while `shop_id` is null. Do not replace a value already stored. Two fills are clean. Nothing else is a guess, so it is left untouched:

1. **`user_id_is_shop`.** Trimmed `user_id` is in the known shop set. Set `shop_id` to that id. This is the path the desk uses now: `user_id` on a shared estimate is the shop id.
2. **`single_seat`.** `user_id` matches `employees.user_id` for exactly one non-blank shop, and rule 1 did not fill. Set `shop_id` to that shop. Two shops do not match this rule.

A field job, a child row, a catalog price, or a person id with no employee seat does not fill the column. Those are guesses. The row stays as it was.

Untouched rows are listed in `estimate_shop_backfill_report`, one row per id. `count(*)` is the count. `row_id` is the id. `RAISE NOTICE` prints the count. Classes:

- **`ambiguous_seat`.** `user_id` sits in two or more shops.
- **`blank_user`.** `user_id` is null, blank, or `*`.
- **`unassigned`.** The id is not a known shop and the person does not have exactly one seat. A missing seat is this class. The file does not treat that person id as a shop.
- **`number_collision`.** Two rows would share one company and the same estimate number, or the same part number and assembly flag. Neither row is filled. There is no unique `(shop_id, number)` index.

A child whose `user_id` matches neither the parent `user_id` nor the parent `shop_id` is not rewritten. The API does not return that child. The report is operator data. It is not an API resource. The company archive excludes it.

### NOT NULL timing

`0265` does not set `NOT NULL`. Ambiguous and blank rows have to stay null, or the migration would invent a company or fail on a live shop. A new partial index is `WHERE shop_id IS NOT NULL`. This file does not add a trigger and does not turn the accepted-estimate freeze off. Before the fill it replaces `crok_accepted_estimate_frozen()`. An update of a project is still refused when the estimate is accepted or submitted, except when the only change is `shop_id` going from null to a value. The fill does not update revisions, sections, lines, part lists, attachments, or shop files, so those freeze branches stay as they were. A trigger that refused a null `shop_id` on insert would break the desk until the write path sets the column, and this design does not change that path.

The API treats null as not proven, so those rows are 404 for every company. The screen keeps finding them by `user_id` until a later release writes `shop_id` on insert, using the same shop id `resolveEstimateScope` already puts in `user_id`.

`NOT NULL`, and a trigger that requires a non-blank `shop_id` on insert and on any update of `shop_id`, wait for a later migration. That file is cut only when a pre-check on the live database reports zero nulls on these nine tables, and zero rows in the collision classes. If the pre-check is not clean, the file is not written. It takes whatever number is free that day. It is not reserved. Existing nulls are not forced with a default.

### Indexes

Created after the fills, not before:

- `projects (shop_id, id)` and `projects (shop_id, number)`, both `WHERE shop_id IS NOT NULL`
- `parts (shop_id, id)` where `shop_id` is not null
- The same partial `(shop_id, id)` index on `terms_docs`, `score_cards`, `tab_items`, `print_logos`, `industry_types`, `part_types`, and `bid_uploads`

The existing unique indexes stay, including `projects (user_id, number)` and the two `parts` indexes from `0186` (material and assembly, each on `user_id, part_number`). `0265` does not drop them and does not add a unique `(shop_id, number)` index. A collision stays a report, not a failed migrate. `ANALYZE` runs on the nine tables at the end.

### Down path

`scripts/migrate.mjs` applies each file once, in basename order, in one transaction. It does not run files under `migrations/down/`. `migrations/down/0265_estimate_company.sql` restores `crok_accepted_estimate_frozen()` to the body from `0245`, drops the partial indexes, drops `shop_id` from the nine tables, and drops `estimate_shop_backfill_report`. It does not delete projects, parts, lines, revisions, or any other estimate row. The operator rollback for a bad apply is the package plus a dump restore.

### Risk

`0265` is **HIGH**. It is a data backfill, and it changes the accepted-estimate freeze so that fill can set `shop_id`. It writes a company onto existing bids and catalog rows. A wrong fill would let one company's key read another company's estimate. Every other change to an accepted or submitted estimate stays refused. The file fills a row only when `user_id` is already a shop, or the person sits in exactly one shop. Every other row is left untouched and listed by id. A null `shop_id` is invisible to every key.

What remains:

- A person id with no employee seat is not treated as a shop. Those rows stay off the API until someone assigns a company. The desk still finds them by `user_id`.
- `parts` is large. A bad plan will hold an exclusive lock the way the first `0186` text did. The 5 second lock timeout rolls the file back instead of waiting. The statement timeout is 10 minutes.
- Read the report before turning Estimating routes on for a company whose untouched count is not zero.

`0266`, the API tables, does not backfill bids. The two files stay separate so a lock timeout on the backfill does not roll back the empty API tables.

## Estimating endpoints

Phase 1 routes live under `/api/v1/estimating/`. The first cut is read-only. Writes below come in a later cut of this phase, after `0265` has been reviewed and new rows store `shop_id`. See Decided (Dec 4).

Reads, all scoped to the credential's company:

| Method and path | What it returns |
| --- | --- |
| `GET /api/v1/estimating/estimates` | Estimates. Filters: `status`, `changed_since`, cursor. Each row includes text `status` and text `bid_state` (`draft`, `published`, `accepted`). |
| `GET /api/v1/estimating/estimates/{id}` | One estimate: number, name, customer name (`client`), description, bid due, tax columns, terms id, sign-off summary. No file bytes. |
| `GET /api/v1/estimating/estimates/{id}/revisions` | Revisions. `status` is text. |
| `GET /api/v1/estimating/estimates/{id}/revisions/{rev}` | One revision, including the stored baseline snapshot. |
| `GET /api/v1/estimating/estimates/{id}/sections` | Sections, in sort order. |
| `GET /api/v1/estimating/estimates/{id}/lines` | Lines. Hours are the stored hour columns, not a client total. |
| `GET /api/v1/estimating/estimates/{id}/totals` | Server totals. The only total the API returns. |
| `GET /api/v1/estimating/parts` | Parts for this company. An assembly includes `member_count`. |
| `GET /api/v1/estimating/parts/{id}` | One part. An assembly includes its members. |
| `GET /api/v1/estimating/assemblies/{id}` | The same part when `is_assembly` is true. 404 when it is not an assembly or not this company. |
| `GET /api/v1/estimating/terms` | Terms documents for this company. Body text is in scope. Logo bytes are not. |
| `GET /api/v1/estimating/score-cards` | Score cards and their lines. |
| `GET /api/v1/estimating/assembly-tab-labels` | Labels already stored per `shop_id`. |
| `GET /api/v1/estimating/estimates/{id}/attachments` | Metadata only: id, filename, content type, size, created time. |

Tax is on the estimate object and inside totals. There is no `/tax` collection.

Writes that are in scope for the later cut of Phase 1:

| Write | Rule |
| --- | --- |
| Create a draft estimate | The server assigns the number from `estimate_number_formats` and sets `shop_id` from the credential. The body cannot choose the company or the total. |
| Patch the header | Name, customer name (`client`), description, bid due, and the stored rates and flags (overhead, profit, tax, business). Not a delete. Not a change of company. |
| Add or patch a section or a line | Stored inputs only: names, qty, unit cost, hour columns, flags. |
| Clone | Body field `confirm` must be `YES`. The new row is a draft with a new number. Revisions, signatures, and accepted state stay on the source. |
| Remove a section | Body field `confirm` must be `YES` in any case. Lines move. The step-up grant is required when the section still has lines. |

Writes that are not in Phase 1:

- Deleting an estimate.
- Publishing a revision, recording a sign-off, or accepting a bid into a job. Accept copies the estimate onto a job, and Jobs is phase 2. Sign-off needs a named person. A key is not a person. The read models return the text state. They do not change it.
- Workbook import, workbook undo, catalog purge, and assembly-block sheet apply. They stay on the step-up list for when a later cut adds them. They are not required to read an estimate.

### Sign-off

An estimate whose published total falls in a dollar band needs one sign-off before it can be accepted into a job. The total is the revision baseline, grand total including tax, from `src/lib/estimate-signoff-core.ts`. Bands are per company on `approval_settings.estimate_bands`. The default bands are $25,000 (project manager or chief estimator) and $100,000 (owner or admin). Under the lowest band, the state is `none`. The author of the estimate does not sign it off. The API returns `signoff` as `none`, `pending`, `approved`, or `rejected`. Those words are the status. Phase 1 does not post a decision.

### Money

The API never trusts a client total. Stored inputs are quantity, unit cost, hour columns, rates, and flags. Totals are computed on the server.

Sub-parts, from `src/lib/member-cost.ts`. The sum is not stored on the assembly. Customer-supplied members are left out of the cost. Hours include them.

- Member cost is the sum of `assembly_members.qty` times each component's `unit_cost`.
- Member hours are the sum of `qty` times each component's `labor_hours` (shop hours).
- Engineering hours use the assembly's own hours when those are above zero. Otherwise they are `qty` times each component's engineering hours.

Line hours, from `src/lib/parts-labor.ts` and `src/lib/hour-types-core.ts`. A missing rate adds zero dollars. Field hours stay on SU/DB.

- Subtotal is quantity times unit cost.
- Each stored hour column is multiplied by quantity and by `(1 − that hour type's adjustment)`, then by the rate linked on Lists / Labor. EN, SH, and SU/DB keep the imported estimating rate until they are linked.
- The parts-and-labor total is that subtotal plus those hour dollars.

Estimate totals, from `computeTotals` in `src/lib/totals.ts`. Direct comes first. Overhead, profit, and tax follow, with the line multiplier, management, project and field costs, and MISC in the places that function already uses. Baseline plus change orders is the revised total.

- Direct is the sum of quantity times unit cost.
- Business (the line multiplier) comes next, from the job rate or from each section's flags. A fixed business amount does not grow with the lines.
- Overhead is a rate on direct plus the line multiplier, or a fixed amount. The returned business figure also includes the multiplier on management. Overhead does not use that management piece as its base.
- Profit stays on material and labor. Management dollars are added after profit so those margins do not land on them.
- Project costs and field costs follow management. A spread block is the same dollars allocated to sections, not added twice.
- MISC is its own adder on material lines. A resolved assembly already left zero-rate blocks out of the MISC base.
- Tax is computed from the estimate's tax flags and the lines. `tax_exempt` yields no tax. The default rate on a new estimate is 8.25%.
- Baseline is the pre-tax subtotal plus tax. Revised is baseline plus change orders that are not void.

A write body that includes `total`, `baseline`, `tax`, `overhead`, `profit`, or `revised` does not store those numbers. The response totals are the server's numbers. The status text on the totals object says how the figure was produced (`server`), so a client does not have to infer that from layout.

## Rollout

Phase 1 is the shared core plus Estimating. Core here means the credential, the per-company module switch, the audit log, cursor paging, idempotency, webhooks, and the pre-approved grant. It does not mean every shared table in the product.

Later phases add modules. They do not reopen the credential or the company wall. A phase adds a migration only when a table it must read still cannot be tied to one company.

Checked on main at `0264_active_shop.sql`. The next free number is `0265`. `0156` stays reserved and must never be used. `0178` stays unused. `0187` is a gap: `0186` and `0189` both say it was claimed and is not used. Do not fill a gap. Other missing numbers stay missing. List `migrations/` or read `ai-map/mig.tsv` the day a file is cut. A migration that lands on main first moves the number. This plan follows the files. It does not add one.

| Phase | What a company gets | Migration |
| --- | --- | --- |
| 1 | Keys, the switch, audit, and read-only Estimating | `0265_estimate_company.sql` is the company column and the backfill. `0266_api_core.sql` is the key, the switch, and the audit log. Webhook delivery and Estimating writes are later cuts. They take whatever number is free that day. |
| 2 | Time and Jobs together | The next free number, and only if `job_cost_codes`, `job_materials`, and `time_segments` still cannot be tied to one company. The export registry marks those three `needsScope`. |
| 3 | Recruit | None expected. Openings, candidates, stages, and applications already have `shop_id`. Notes, scorecards, and interviewer links are proven through those parents. The public job-feed cache stays off this API. |
| 4 | Purchasing, Expense, and Approvals together | The next free number, and only if one of those tables has no company predicate. |
| 5 | Account and Reports | The next free number, and only if a table has no company predicate. Accounting import joins the step-up gate in this phase. |
| 6 | CRM as a full module, Labor, Surveys, Banners, Sandbox | The next free number, and only if a column is missing. |
| 7 | Chat, Mail, Apps, Software, Windows | The next free number, and only if a column is missing. |

`0265` and `0266` are the phase 1 files. A later phase that needs no schema change does not leave a gap. The next phase uses whatever number is free that day.

`0186_gvoss_assemblies.sql` is already on main. It added `assembly_tab_labels` with `shop_id`. Do not create another file numbered `0186`. The export registry is on main (`src/lib/company-archive-registry.ts`) and already lists `assembly_tab_labels` under `estimate`. Phase 1 registers the new API tables, and `estimate_shop_backfill_report` as excluded, in that registry in the same change as `0265` and `0266`.

## Decided (Dec 4)

These six points are decided. They are not open questions.

| Decision | What was decided |
| --- | --- |
| A turned-off module is also hidden from that company's menu. | Off hides the module in that company's menu and returns 404 on the API. The menu shows the words On and Off. Me stays. CROKPIT stays for the Owner. Sandbox stays on the menu because `storage` is status-locked. The API still returns 404 when that entitlement is off. Data already stored is kept. Turning the module back on shows the same rows. |
| Files are metadata only in Phase 1. | Id, filename, content type, size, and created time. No bytes, no volume key, no workbook chunks, no logo bytes. |
| Estimating is read-only first. Writes come in a later cut. | The first Estimating cut is read-only. Core still creates keys, changes the switch, and registers webhooks, because those rows are new and the company comes from the credential. Estimating writes (draft, header, lines, sections, clone, section remove) are a later cut in this phase, after the backfill report has been read and inserts store `shop_id`. Publish, accept, sign-off, import, and deleting an estimate are not in that cut. |
| Use the listed Estimating webhook events. | `estimate.created`, `estimate.updated`, `estimate.cloned`, `estimate.revision.published`, `estimate.signoff.pending`, `estimate.signoff.decided`, `estimate.section.removed`. The body carries ids and the text status. It does not carry file bytes or a client-supplied total. The app emits these when the desk does the work, including during the read-only cut. |
| The estimate's customer name is the estimate's own text. No CRM account is created. | `projects.client` is that text. Phase 1 reads it and, in the write cut, patches it. The API does not create a CRM account. `crm_account_id` is returned only when this company has CRM turned on. When CRM is off, that field is omitted and the estimate is still returned. Deleting a CRM account already clears only the link. |
| An Owner or an Admin, with MFA step-up, may turn a module off and create API keys. | The same people rotate and revoke a key, and register a webhook address. A developer role cannot. The check is the one in `docs/mfa-step-up.md`. |

## Risks

- **`0265` can be taken before the file is cut.** Head on this plan is `0264`. List `migrations/` the day the file is written. Do not reuse `0186`. Do not fill `0156`, `0178`, `0187`, or any other gap.
- **The Estimating backfill is HIGH.** See the risk section above. Do not enable Estimating routes on a report that has not been read.
- **The menu switch and the API switch are different stores until Phase 1.** `company_module.status` is install-wide and has no company id. The new entitlement is per company. Off hides the module in that company's menu and returns 404 on the API. Data already stored is kept. Turning Estimating back on shows the same rows.
- **A company key is not a person.** The key's ceiling is the module plus read or write. It does not become an Estimator or a Project Manager. The first release records the credential id as the actor and refuses any action that today requires a named person, other than the pre-approved grant. Sign-off is one of those actions.
- **Someone with two companies.** The app already picks one seat when a person belongs to more than one company. A key is issued to one company at creation. It does not follow that person's seat. The backfill does not assign a bid to one of two shops.
- **Files.** Product files hang off the job, while the export registry lists `attachments` under Estimating. Phase 1 returns attachment metadata on the estimate. Bytes stay on the volume, the same rule as a company export, and are not in this phase.
- **Webhooks leave the building.** An Owner can point events at any HTTPS address. That is a data path off the install. Step-up on registration is the control. Whether the install should also refuse addresses that are not on an allowlist is still open. There is no paid relay in this design.
- **Webhook secrets cannot be stored as a one-way hash.** The server has to sign the outgoing body. Those secrets are encrypted at rest, shown once, and never logged. API keys stay one-way hashes, because the server only has to compare them.
- **Public careers and this API.** Keeping the careers host public is an existing exception. This design must not widen it, and must not put shop candidates or interviewer notes on that host.
- **Local AI.** No cloud model call, and no external API in front of the shop model. A module API client must not be a back door into that.
- **Destructive grants are short.** Ten minutes is enough for a person at a keyboard and tight for a batch job that waits in a queue. The workbook hold is 30 minutes. Lengthening any other action is a separate decision, not a silent change in phase 1.
- **Read-only Account and Reports.** A report can reveal a module the company turned off, if the report definition still points at it. Phase 5 should refuse a report whose source module is off.

## Technical appendix

### What already exists

Module ids, labels, and the built-in status live in `MODULE_REGISTRY` in `src/lib/modules.ts`. `STATUS_LOCKED` is `me`, `crok`, and `storage`. Company status overrides are `company_module.status`. Access levels are `none`, `view`, `edit`, and `admin`. System roles are `owner`, `admin`, `it_admin`, `it`, `chief_estimator`, `estimator`, `viewer`, and `developer`. Project Manager is a custom role, not a system role. Defaults are in `src/lib/access.ts`.

Sign-in is Better Auth in `src/lib/auth/server.ts`. Local mode is the default: email, password, and the authenticator pass. Broker mode is opt-in. The session cookie is not a module-API credential. Raw routes check the caller through `authorizeRoute` in `src/lib/route-guards.ts` (device token, cron secret, or session). Server functions use `authMiddleware`, which also calls `assertMfaPassed`. The public allowlist is `src/lib/auth/auth-crawl.test.ts`. The only API route on it is Better Auth itself (`src/routes/api/auth/$.ts`). The careers host is `server/middleware/crok-careers.ts` and is a different host, not an `/api` exception.

Step-up is `requireMajorStepUp` in `src/lib/auth/mfa-methods-core.ts`. Grants are rows in `shop_mfa_step` (migration `0185`). A workbook batch uses `shop_mfa_hold`. Company restore already reads `X-Crok-Step-Up` on `src/routes/api/company-export.ts`.

Shop isolation for people is `shopIdFor` in `src/lib/access.ts`. A person with more than one seat is resolved by `chooseShopSeat`. Estimate rows are stored under the shop id when the caller has estimate access, and under the person when they do not (`resolveEstimateScope`). `bypassesShopFilter` in `src/lib/job-guard-core.ts` is true only for the platform developer account. Owner and Admin never skip the shop filter. Some tables also have row security on `current_setting('crok.shop_id', true)`, fail-closed when that setting is missing. The API sets it for the transaction and does not offer the platform-developer skip.

Rate limiting today is Better Auth's per-IP window for sign-in paths (`src/lib/auth/rate-limit.ts`). Get-session is exempt because an office shares one address. The module API limits by credential and by company for that reason. Do not reuse the sign-in window as the API ceiling.

Totals are `computeTotals` in `src/lib/totals.ts`. Sub-part sums are `MEMBER_COST_SELECT` and `MEMBER_HOURS_SELECT` in `src/lib/member-cost.ts`. Line hours are `partsLaborOf` in `src/lib/parts-labor.ts`.

### Export ownership

Which module owns each company table is `src/lib/company-archive-registry.ts`, with the rules in `docs/module-export-contract.md`. That registry is on main. It adds no migration. `assembly_tab_labels` is owned by `estimate`.

The registry is the boundary this API will enforce. A route may touch a table only when the table's `owner` is that module, `core`, or a dependency the route declares. `COMPANY_EXCLUDED` tables are not API resources. That includes sign-in rows, sessions, authenticator secrets, the applicant portal, the public job-feed cache, host telemetry, and `company_module` itself. `estimate_shop_backfill_report` is excluded. It is created by `0265`.

`ai_access` is owned by `local-ai` and is export-only: copied, never wiped. `api_audit` follows that rule. Key hashes and the entitlement rows are company data owned by `crok`. Plaintext keys are not stored, so they cannot appear in an archive. Webhook signing secrets are encrypted company data and must not be written to a log during export or restore.

The check that keeps the registry honest is `src/lib/company-archive-registry.test.ts`. It parses `migrations/*.sql` and fails when a table is neither owned nor excluded. It runs in the existing test shards. The OpenAPI drift test should follow that pattern, not a new workflow job.

The exporter still marks these `needsScope`. Phase 1 Estimating does not add a column for the ones a parent or `company_id` already proves:

- `estimate_hour_rates` — join `projects` after `0265`
- `bid_upload_chunks` — join `bid_uploads` after `0265`; not served in Phase 1
- `hour_types` and `part_hours` — predicate is `company_id`
- `price_list_row_hours` — join `price_list_rows` to `price_lists.shop_id`; not a Phase 1 route
- `job_cost_codes`, `job_materials`, `time_segments` — phase 2, and only if they still have no predicate
- `employee_groups` and `employee_records` — CROKPIT data the exporter cannot scope. Not an Estimating route.
- `file_upload_chunks` — core file bytes. Out of Phase 1 with the rest of the file bytes.

### Phase 1 tables

`0265_estimate_company.sql` is the company column, the backfill, the report, and the partial indexes. The fill rules are in Company scoping for Estimating.

`0266_api_core.sql` creates empty tables only:

| Table | Purpose |
| --- | --- |
| `shop_module_entitlement` | `shop_id`, `module_id`, `enabled`, who changed it, when. Primary key `(shop_id, module_id)`. A missing row means the module stays on. |
| `api_key` | Id, `shop_id`, prefix, hash, module list, `can_write`, created by, `revoked_at`, `last_used_at`. No plaintext. |
| `api_audit` | Append-only. Company, credential id, module, method, path template, status, when. Trigger refuses update and delete. |

OAuth clients, idempotency rows, webhook endpoints, and the pre-approved API grant table wait for a later cut. `shop_mfa_step` stays the interactive grant. Creating a key and turning a module off use that gate (`api.key`, `module.switch`).

### Request shape

```
Authorization: Bearer <key or access token>
Idempotency-Key: <caller-chosen id>     # writes
X-Crok-Step-Up: <grant id>               # major delete, import, restore
```

Success lists:

```json
{ "data": [], "next": null }
```

`next` is an opaque cursor. Clients send it back as `cursor`. They do not parse it.

A totals object includes the server figures and `"computed": "server"`. Status fields are words, for example `"bid_state": "draft"` and `"signoff": "pending"`.

Errors are `{ "error": "<stable-code>" }` with no stack and no SQL. Codes used above: `unauthorized` (401), `forbidden` (403), `not_found` (404), `rate_limited` (429), `idempotency_conflict` (409). A disabled module uses `not_found`, not a distinct code. So does a row this company does not own.

Webhook body, signed with HMAC-SHA256 over `timestamp + "." + raw body`. The signature header carries the timestamp. Receivers reject a timestamp older than five minutes. Signature secret is the endpoint secret, not the API key.

OpenAPI generation reads the Zod definitions beside the routes and writes a committed spec. The drift test regenerates it and compares bytes.

### What phase 1 deliberately leaves out

Session cookies on `/api/v1`. Personal API keys. A role field on the key. Per-module archive files. A public OpenAPI URL on the install (the spec ships in the repo; the live install still requires a credential). SMS. A grant minted by the client. Any cloud model call. Any change to the careers host allowlist. File bytes. Deleting an estimate. A sign-off posted by a key. Accepting a bid into a job. Recruit, Jobs, and Time routes.
