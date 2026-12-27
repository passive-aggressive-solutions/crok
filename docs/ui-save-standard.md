# Save standard

One way to save, everywhere in CROK. People should never have to hunt for a Save button. If a screen has one, it stays on screen. It stays dim until something changed, and it lights up only when there are unsaved changes.

Auto-save is the default for a single control. A Save button is for a form, or for a change that should not land until the person confirms it.

## Fit

Every dialog and input box is reviewed for fit and to keep mouse movement short. Size fields to their content (set-and-forget settings especially). Use tabs or another method instead of long scrolling. Never put a scroll inside a scroll unless the owner directly asks for one. Favor fast, easy click-and-go operator flows.

A short value, such as a percent or a day count, does not span a half column. The save standard still keeps one scroll for a long form inside its panel, with the save control on screen. That panel is the only scroll. A dialog does not add another.

## Auto-save

Use this for a toggle, checkbox, dropdown, one inline field, a reorder, or a drag and drop.

- Save on change. Text waits about 800ms, and also saves on blur.
- Show a small status by the field or in the panel header: **Saving…** / **Saved** / **Couldn't save – Retry**.
- No Save button.

Pieces: `useAutoSave` and `SaveStatus` (`MutationStatus` when a mutation already saves on change).

## Save button

Use this for a multi-field form, and for a consequential edit: money or amounts, a role's defaults, an approval or sign-off, settings that change what other people see, or anything that has to be valid across fields.

- One shared bar: `StickySaveBar`.
- A page or form bar renders in the app header, beside Search, from 768px up, so it does not scroll away. Below that, the same bar is a fixed bottom action bar above the safe area. Save is the primary control and Discard is secondary. Both are at least 44px. The bar is above the page and under dialogs, and it never sits in the top header. Long forms scroll with the page. The screen still fits.
- An inline row save, a dialog save, and an add-line row stay with their fields (`home="local"`).
- Save is disabled until the form is dirty. It uses the primary style only while there are unsaved changes.
- Discard (or Cancel) puts the form back.
- Ctrl+S or Cmd+S saves. The editor that opened last wins, so a line edit beats the page.
- Leaving the screen with unsaved changes asks: "You have unsaved changes. Leave without saving?"
- Errors sit on the bar, next to Save.

Pieces: `useDirtyForm` (dirty check + the leave warning) and `StickySaveBar`.

A single dropdown still auto-saves, even on a permissions screen. A set of fields that are saved together uses the bar. "Apply to everyone on this role" stays its own button. It is not Discard.

Create, send, delete, submit, and download actions are not this standard. They keep their own verb (Add, Send test, Submit week, Save Word).

## Where it lives

| Piece | File |
| --- | --- |
| Timing, dirty check, shortcut, status words | `src/lib/save-standard.ts` |
| `useAutoSave` | `src/components/save/use-auto-save.ts` |
| `SaveStatus` | `src/components/save/save-status.tsx` |
| `useDirtyForm` | `src/components/save/use-dirty-form.ts` |
| `StickySaveBar` | `src/components/save/sticky-save-bar.tsx` |
| Leave warning (one for the page) | `src/components/save/unsaved-guard.tsx` |

## Inventory

Classification is the rule above. "Converted" means this change uses the shared pieces.

### Converted

| Screen | Where | Kind | What changed |
| --- | --- | --- | --- |
| Timesheet grid | `src/components/time-sheet.tsx` | Save button | "Save as {category}" stays in the categories panel. Dim until a block is ready, primary when it can be saved. Move, resize, and pin of the four desktop panels are remembered on this device. Reset layout puts them back in a row. |
| Timesheet (phone) | `src/components/time-mobile.tsx` | Save button | Add / edit time. Bar pinned to the form. Dim until the entry differs from what was loaded. |
| Shop time rules | `src/components/shop-time-settings.tsx` (`/settings?tab=time`) | Save button | Week start, day hours, hours before OT, clock AM/PM, and Weekend OT. Owner and Admin. The bar stays with the form. Everyone else can view. |
| Time drop hours | `src/components/time-rules.tsx` (`/time/settings`, and the same card on My settings) | Auto-save | The hours in the drop. Clock labels follow the shop. Saving… / Saved / Retry. |
| Estimate header | `src/routes/jobs.$ref.tsx` | Save button | Name, client, description, files, PM, notes. The old half-second auto-save is gone so there is one path. On a wide screen the bar sits in the app header. On a phone it is the bottom action bar. Those fields are on the Job info tab. |
| New estimate | `src/components/new-estimate.tsx` (`/new`) | Auto-save | Name, customer, and this estimate due date. Description is optional. Status is Saving… / Saved / Save failed — retry. The first save shows Saved, estimate #N and opens that estimate with replace, on the same Labor and Material tabs. Print opens the existing preview. |
| Estimate line | `src/components/line-items.tsx` | Both | Money fields use the bar. A corrected description on a line already in the section saves on its own, including on blur, and an hour edit does not write over it. |
| Estimate builder | `src/components/estimate-builder.tsx` (`/jobs/$ref?tab=builder`) | Both | Placing, moving, attributes, links, shell attributes, and parent picks save on change. Saving… / Saved / Retry. Save to estimate stays its own verb. It writes each block's quantity, the catalog price, and the catalog hour buckets, and it reorders sections from the shell flow. Load estimate lines stays its own verb. It asks beside the button, then adds one block per line the builder does not already own. |
| Assembly parts on an estimate line | `src/components/estimate-detail.tsx` | Auto-save | The chevron only opens that line's parts, grouped by block. A block's MISC choice saves on change. Saving… / Saved / Retry sits on that list. Sync from the sheet is its own verb and asks for step-up before it applies. |
| Estimate settings | `src/routes/print-options.tsx` | Save button | Proposal, letterhead, and rates, on their own tabs. The bar stays with that form. Rates holds Added PM Inhouse and Added PM Field, sized to the percent, with Save and Discard beside them. Numbering and accreditation keep their own saves. Markup is on the estimate. |
| Chat settings | `src/routes/chat-settings.tsx` | Auto-save | Roster, ring, prefer, and phone ring save on change. Phone ring uses `MutationStatus`. No Save button. Test ring is its own verb. Group meetings are not a saved setting. |
| Chat channels | `src/components/chat-board.tsx` (`/chat`) | Both | Rename channel uses the bar. A topic title saves on change. Private membership saves on each checkbox. Create channel, Archive, Join, Start topic, Send, Move, Attach, and Delete stay their own verbs. |
| Chat knobs on My settings | `src/routes/me.settings.tsx` | Auto-save | Roster, ring, prefer, phone ring, and the notification switches. `MutationStatus` next to the heading. Allow notifications and Test ring are their own verbs. Group meetings are not a saved setting. |
| Manufacturing notices | `src/routes/me.settings.tsx` (Notifications) | Auto-save | Each event and its email box save on change. `MutationStatus` next to the heading. Allow notifications in this browser is its own verb. The page is Not found while Manufacture is closed. |
| Chat mute | `src/components/chat-text.tsx` (`/chat`) | Auto-save | Mute on a channel or a thread saves when the box changes. |
| My settings, other single controls | `src/routes/me.settings.tsx` | Auto-save | Palette choice, Color-blind safe, temperature, helper level. Status next to each heading. |
| Desktop style | `src/routes/me.settings.tsx` (Workspace, Appearance) | Auto-save | Classic or Mint. One choice, saved on change. Classic is the default. |
| Helper motion | `src/routes/me.settings.tsx` and the kettle menu | Auto-save | Animate helper. One checkbox, saved on change. Eyes, blinks, and the idle wobble. |
| Helper model | `src/components/local-ai-desk.tsx` (`/apps/local-ai`, Models) | Auto-save | Helper backend (GPU gateway, or Modalix when that box is configured) and, on the gateway, which enabled chat model. Owner and Admin. Refresh helper index stays its own verb and stays off on Modalix. |
| Grok | `src/components/grok-settings.tsx` (`/apps/local-ai`, Models) | Save button | Enable, the xAI acknowledgement, the allowed models, and the monthly token cap. The software owner can change them. Anyone else who can open Models sees the form read-only. Turning Grok on asks for step-up. The bar stays with the form. |
| Studio | `src/components/local-ai-studio.tsx` (`/apps/local-ai`, Studio) | Verb | Image or video, model, prompt, length, size, and the two add-ons. Generate starts the job. Cancel, download, and Open in My Files stay on the job row. |
| Custom colors | `src/routes/me.settings.tsx` | Save button | Several colors plus a contrast check. Save custom is dim until they differ, and it will not save a pair that would hide the text. |
| ME home layout | `src/routes/me.index.tsx` | Auto-save | Reorder and widget toggles already saved on a short delay. The status uses the same words. |
| CROKPIT company record | `src/components/company-settings.tsx` | Save button | Company name and shop id, in one card. Save and Discard sit in that card's header. The Company Modules note is help text under the fields. Office locations is its own tab. Row id 1 is still the company record. |
| Company shops | `src/components/company-shops.tsx` (Settings, Company, Shops) | Verb | Owner only, including the software owner. The list is every company row: name and shop id. Add shop is a compact dialog and uses the existing step-up. Use this shop is on the row menu. |
| Header shop | `src/components/shop-switcher.tsx` | Auto-save | Owner, admin, and the software owner. The current shop name is text. Picking another shop saves at once. Saving… / Saved / Retry sits beside it. Lists follow that shop. |
| Office locations | `src/components/office-locations.tsx` | Save button | Name, code, address, time zone, and Show on estimate, on Company settings and Shop desk settings. The zone picker and the checkbox are part of the form. Show on estimate stays off until an owner or admin saves it on. The bar stays at the top of the tab. Set main, archive, restore, and reorder are their own actions. Switching Company settings tabs asks before dropping a draft. |
| Home offices | `src/components/home-offices.tsx` | Auto-save | One dropdown per person on Shop desk settings. Owner and Admin edit. Everyone else can view. |
| Job office | `src/routes/field.index.tsx` | Auto-save | One compact office chip on the job. Choosing an office saves at once. Status sits beside it. Add office is its own verb for an owner or admin. |
| Employee home office | `src/components/employee-record.tsx` | Save button | Part of the People record form. |
| Windows module | `src/components/company-settings.tsx` | Auto-save | One checkbox on a compact Features row. The hint sits on that row. |
| CROKPIT role defaults | `src/components/shop-roles.tsx` | Save button | The access-level set. Bar pinned under the role. Apply and Delete stay separate. |
| CROKPIT role grants | `src/components/shop-roles.tsx` | Auto-save | Each screen or number dropdown saves on its own. Status by the table. |
| CROKPIT employees | `src/components/employee-record.tsx` (`/desk?section=record`) | Save button | The People record, including PTO hours. Bar pinned under the fields. |
| People, Is manager | `src/components/shop-access.tsx` | Auto-save | One checkbox in the person dialog (Profile). Owner and Admin. Saving… / Saved / Retry. |
| People, name | `src/components/shop-access.tsx` | Auto-save | One name field in the person dialog, normal height. Saves through the employee update (owner or developer, same check as Add employee). Saving… / Saved / Retry. |
| CROKPIT tuning | `src/components/pid-cockpit.tsx` | Save button | The tuning set. Revert and Reset stay separate. |
| CROKPIT score | `src/components/pid-cockpit.tsx` | Save button | One score, confirmed. Dim until the number changed. |
| Company modules | `src/components/cockpit-modules.tsx` | Auto-save | Each status dropdown. Status by the list. |
| Module volumes | `src/components/module-storage.tsx` | Auto-save | Assigning a volume. Status by the list. |
| Add or adopt a volume | `src/components/module-storage.tsx` | Save button | Multi-field plan. Bar in the form. Dim until it has a name. |
| Company mail | `src/components/mail-settings.tsx` (`/me/mail-settings`) | Save button | Provider, servers, secrets. Bar stays at the top. Dim until something changed. |
| System mail | `src/components/system-mail-panel.tsx` (`/settings`) | Save button | SMTP settings. Send test stays its own action. |
| Shop desk settings | `src/routes/settings.tsx` | Save button | Hosts the system mail panel above. |
| Desktop for new people | `src/components/desktop-company-default.tsx` (`/settings?tab=desktop`) | Auto-save | One choice, Classic or Mint. Business owner and the software owner. Saving… / Saved / Retry. People who already picked a style keep it. |
| Left menu pin | `src/components/nav-rail.tsx` | Auto-save | Pin menu open. One toggle, saved on change. Status shows while the menu is open. |
| Local AI model and caps | `src/components/local-ai-desk.tsx` | Save button | Display name, model id, and the daily caps. Save model stays dim until a model id is chosen. When the gateway allowlist is known, the id is a choice from that list. Rename on a saved row saves on its own. Set as default marks one enabled local model. The model picker on a chat saves on change and opens on that default when the person has not chosen. Send and Delete stay their own actions. |
| Local AI images | `src/components/local-ai-images.tsx` (`/apps/local-ai`, Images tab) | Save button | Which image models are on, and the daily image limits. Owner and Admin. The content filter is its own bar, and only an Owner can save it. Create image, Download, and Save to job stay their own verbs. |
| Local AI documents | `src/components/local-ai-documents.tsx` (`/apps/local-ai`, Documents tab) | Both | Index this shop and Allow CUI and ITAR save on change. Folder and clearance use the bar. Index file and Delete stay their own verbs. |
| Module on the rail | `src/components/nav-rail.tsx` (9-dot grid) | Auto-save | Pin or unpin each module from the grid. Saved on change. Status shows in the grid header. The rail rows have no remove button. |
| Labor view range | `src/components/labor-desk.tsx` | View control | 2 to 12 weeks stay, and 3, 6, 9, and 12 months are added. One wrapping row on the board and the heat map. The board still opens on 4 weeks with Day columns. Utilization still opens on 12 weeks. A choice is remembered on this device. No Save button. Planned vs actual keeps its own dates. Capacity on Utilization stays a Save button. |
| Org chart | `src/components/org-chart.tsx` (`/desk?section=org`) | View control and auto-save | Find, fit, zoom, hide empty, and collapse stay view controls. Owner or Admin can drag a person under a manager or into a group. That saves the supervisor. Print and PNG stay their own verbs. Viewer and above can look. |
| Engineering Library | `src/components/vault-files.tsx` (`/engineering`, Library) | View control | Folder tree, search, status, and checkout filters. Preview and compare are their own views. No save. |
| Engineering title block | `src/components/drawing-title-map.tsx` (`/engineering`, Title block) | Save button | Read title blocks, and the tag map. Engineering admin and IT admin. The bar stays with the fields. |
| Shop import, column mapping | `src/components/shared-import-desk.tsx` (`/import`) | Save button | One step per screen. The mapping step uses the bar. Upload, Preview, Import and Undo stay their own verbs. |
| Estimating workbook | `src/components/estimating-workbook-desk.tsx` (`/import`) | Save button | One preview screen with tabs. Sheet roles, fallback columns, customer, price date, rate kinds, and unresolved parts use the bar. Picking the workbook is Upload. It is scanned, then read. Import and Undo stay their own verbs. |
| Points import | `src/components/bid-points-desk.tsx` (Estimate desk) | Save button | Setup, upload, column mapping, and a read-only preview. The mapping step uses the bar inside the dialog. Continue, Upload, and Preview stay their own verbs. Commit is not in this preview. |
| Live connection credentials | `src/components/import-connections.tsx` (`/import`) | Save button | One connection per screen. The credential form uses the bar. Pull stays its own verb. Secrets are not shown again. |
| Approval settings | `src/components/approval-settings-desk.tsx` (`/approvals/settings`) | Save button | Timesheets, expenses, purchases, and contract review tiers and ranks. One tab on screen, its own bar. Owner and admin. |
| Contract review | `src/components/contract-review-form.tsx` (Estimate desk, Contract review tab) | Save button | The seven considerations and the dates on the working revision. Derived fields follow the estimate. A published revision is read-only. The bar stays with the form. A note stays behind + Add note until one is written, then the box grows with the text. Signatures open after publish. Accept stays its own verb. Signature 1 and Signature 2 are dropdowns; choosing a person sends the sign request. Each signature uses the step-up dialog and stays its own verb. |
| Developer test mode | `src/components/developer-test-desk.tsx` (`/settings?tab=developers`) | Auto-save | Owner and Admin. The master switch and each Testing checkbox save on change. Add and Remove stay their own actions. |
| People, Developer flag | `src/components/shop-access.tsx` (`/desk`, People, Roster) | Verb | Owner and Admin. Opens a step-up dialog from the person dialog (Access). Not Developer Test Mode. Turn on and Turn off stay their own verbs. |
| Developer coder | `src/components/coder-desk.tsx` (`/diagnostics/deploys`, Developer tab) | Auto-save | Owner and Admin of this install. Each skill switch saves on change. The engine and the tier are sent with Submit. Fast is the default. Big says that loading takes minutes. Submit, Cancel, and Create credential stay their own verbs. Lab GPU mode is a switch on this tab and on Local AI. Turning it on asks for step-up. Turning it off saves at once. |
| Company map favorites | `src/components/company-map-desk.tsx` (`/apps/company-map`) | Verb | Add favorite, Save rating, Find and pin, and Delete are their own verbs in compact dialogs. Dragging a selected pin saves on drop. Zoom on the toolbar is a view control (Region, City, Neighborhood, Street). It is remembered on this device for the signed-in person. No Save button. The list beside the map is the only scroller. |
| Software library | `src/components/software-desk.tsx` (`/apps/software`, Manage tab) | Save button | Name, vendor, platform, version, category, license, homepage, description, and notes. Owner and Admin. The bar stays above the form. Archive, upload, fetch, and delete stay their own verbs. |
| Purchasing order | `src/components/purchasing-desk.tsx` (`/purchasing`) | Verbs | One order on screen. Quotes, Receive, and Documents are tabs. Add quote, Place order, Record receipt, and Close stay their own verbs. |
| Manufacture kit | `src/components/work-order-bom.tsx` (`/manufacture`) | Verbs | Order, BOM, and Shortage share the open work order. Send to manufacturing, Pick, and Delete kit stay their own verbs. Send, a shell drop, and Delete kit ask for step-up. |
| Recruit job feed | `src/components/recruit-job-feed.tsx` (`/recruit`, Job feed tab) | Both | Owner and Admin. Enable on a board saves on change. Add board and priority states use the bar. Coverage is one list: each state once, with its count and a priority checkbox, scrolling under the bar. Import CSV, Add reviewed starter boards, and Fetch now stay their own verbs. View jobs opens that board's saved listings in the same tab. |
| Job settings | `src/components/job-setup.tsx`, `src/routes/field.settings.tsx` | Save button | Number format, folder template, and cost codes. Each tab has its own bar. Upload, Add industry, and Remove stay their own verbs. |
| Volume snapshot policy | `src/components/volume-snapshots.tsx` (`/desk?pane=modules`, Volumes, Snapshots) | Save button | Keep hourly, daily, and monthly. Owner, Admin, and IT Admin. The bar stays with the counts. Ask for snapshot now and Ask to restore stay their own verbs. |
| Surveys | `src/components/surveys-desk.tsx` (`/surveys`) | Verbs | One screen, three tabs. Create survey and Submit answers stay their own verbs. The button stays at the bottom of the tab. |
| Banners | `src/components/banners-desk.tsx` (`/banners`) | Verbs | One screen, two tabs. Create banner stays its own verb. Mute and Unmute are their own verbs. Unmute is on My settings. |
| Badge thresholds | `src/components/badge-thresholds.tsx` (`/desk?pane=modules`, Badges) | Save button | Bronze, silver, and gold points for each module. IT Admin. The bar stays above the list. |
| Lists hour rates | `src/components/hour-labor-links.tsx` (`/lists`, Labor) | Auto-save | Each hour type picks a labor line. Saves on change. Saving… / Saved / Retry. The labor item form stays a Save button. |
| Module maintenance | `src/components/dependency-diagnostics.tsx` (`/diagnostics`, Dependencies, and `/settings?tab=maintenance`) | Auto-save | One offline switch per module. Admin rank or higher, and IT Admin. Saving… / Saved / Retry. Diagnostics stays available. |

### Diagnostics

Diagnostics (`/diagnostics`) opens on System. Database and system are read-only probes. Dependencies lists each service and which modules it affects. Taking a module offline is one switch per module and saves on change (Admin rank or higher, and IT Admin). The same switches are on Shop desk settings, Maintenance. System mail test, authenticator reset, and remove-people are one-shot actions, not saves. The SMTP settings those tests use live on Shop desk settings and are converted. Deploys (`/diagnostics/deploys`) is read-only: version, history, and migrations. It has no save control.

### Remaining

These still use their own Save (or they already save on change without the shared status). Next pass should move them onto the pieces above.

| Screen | Where | Kind |
| --- | --- | --- |
| Tab lists | `src/routes/lists.tsx` | Save button (multi-field item) |
| Material editor | `src/routes/parts.tsx` | Save button |
| Assemblies | `src/routes/assemblies.tsx` | Save button |
| Terms | `src/routes/terms.tsx` | Save button |
| Score cards | `src/routes/scorecards.tsx` | Save button (score and card) |
| Job cost codes | `src/components/job-cost-codes.tsx` | Save button (edit row) |
| Accreditation defaults | `src/components/accreditation-panel.tsx` | Save button |
| Reports | `src/routes/reports.tsx` | Save button (Save / Save as) |
| Recruit desk and board | `src/components/recruit-desk.tsx`, `src/components/recruit-board.tsx` | Save button (stages, draft). Submit stays an action. |
| Feedback edit | `src/components/feedback-board.tsx` | Save button |
| First-run setup | `src/routes/setup.tsx` | Save button (mail step). Sign-in screens stay as they are. |

Not saves, left alone on purpose: Add line, Add job material (the Part # row on the job; Add stays the verb), Add change order, Add schedule row, Clock in / out, Submit week, Send email, Send test, Create role, file downloads (Save Word / Save Excel), and every sign-in, password, and authenticator step. The office editor autosaves to My Files. Picking a job folder moves that file onto the job and removes the My Files copy. Close stays.
