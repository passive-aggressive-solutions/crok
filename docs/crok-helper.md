# CROK helper reference

Generated from `src/lib/help/screen-help.ts`. Do not edit by hand. Change the help content, then run `node --experimental-strip-types scripts/helper-doc.mjs`. A test fails when this file is out of date.

This file says what the in-app helper (the kettle in the bottom-left corner) must show on every screen at every level. Compare the live helper against it and report differences. Do not change the site.

## How the helper works

Levels are set per module in My settings (or from the kettle menu on any screen):

| Level | Menu hint | What it shows |
| --- | --- | --- |
| Off | No helper | Only a small glyph to turn it back on. No bubble, no tour, no tips. |
| Noob | Show me everything | First-visit greeting once per screen and content version (not on Manufacture, Receiving, Shipping or Purchasing, and not when you chose Don't greet me here). Field hints on first focus. The menu shows the purpose line, Show me how, Good to know (the Novice tips) and More tips (the Expert tips). |
| Novice | Just tips | No greeting and no field hints. The menu shows the purpose line, Show me how, Good to know (the Novice tips) and More tips (the Expert tips). |
| Expert | Stay quiet | No greeting and no field hints. The menu shows the purpose line, Show me how, Power tips (the Expert tips), Keyboard shortcuts, What's new and Basics (the Novice tips). A dot on the kettle marks unseen What's new. |

Show me how (the walkthrough) is the same at Noob, Novice and Expert. Rules, in `src/components/crok-helper.tsx` and `src/lib/help/tour-plan.ts`:

- It always starts at step 1. The steps are planned once, when it starts: the steps for this screen width whose target is on screen, plus steps that wait for an earlier action.
- The bubble title is `Step N of M`. M counts the planned steps, so the number is the real position. A step whose target is not on screen is left out of the plan, never shown and never counted.
- Back goes one step back and is disabled on step 1. Next goes one forward. The last step's button reads Done. Skip tour and Esc close it. Close and Done remember the tour was seen.
- If a target disappears during the tour, that step is dropped and the walk goes on in the direction it was going. Back never lands on a step that skips itself forward again.
- If no target is on screen the kettle says it has nothing to point at.
- Steps marked optional point at things that depend on a role, a tab or data on the page. A step with a device is shown only at that width.
- A screen with panes (CROKPIT, Account, CROK Vault) has its own help per pane, chosen by the `?pane=` or `?tab=` value in the address.

Content rules: plain words, name the visible button label, no screen numbers, no old product name, no person or assistant names, text of 160 characters or less, and no wording that limits CROK to one trade.

## Contents

- Shop desk (`home`): Shop desk settings
- ME (`me`): ME, My settings, Feedback, Approvals, Approval settings, My Files
- Material (`material`): Purchasing
- Estimate (`estimate`): Estimates, New estimate, Estimate desk, Material, Material, T&C editor, Score cards, Settings, Proposal, Tab lists, Diagnostics, Deploys
- Expense (`expense`): Expense
- Sandbox (`storage`): Storage
- Job (`job`): Jobs, All Jobs [tab=jobs]
- CRM (`crm`): CRM
- Chat (`chat`): Chat, Chat settings
- Time (`time`): Time, Time settings
- Labor (`labor`): Labor & Resources
- Apps (`apps`): Apps, Spreadsheet, Document, Presentation, PDF, Windows, Local AI, Quick document
- Report (`report`): Reports
- Software (`software`): Software
- Company Map (`company-map`): Company Map
- CROK Vault (`engineering`): CROK Vault
- Manufacture (`manufacture`): Manufacture
- Receiving (`receiving`): Receiving
- Shipping (`shipping`): Shipping
- CROKPIT (`crok`): CROK
- Account (`account`): Account, Import
- Surveys (`surveys`): Surveys
- Banners (`banners`): Banners

## Module: Shop desk (`home`)

### Screen: Shop desk settings (`home-settings`)

- Address: `/settings`
- Content version: 1
- Purpose line: Shop desk settings: mail, offices, the shop's time rules, and the desktop new people start on.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 3 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 3 | any | `[data-help="homeset-time"]` | `src/routes/settings.tsx` | Time is the shop's week, overtime and clock. Owner and Admin save it. Everyone else can view. | Next button |
| Step 2 of 3 | any | `[data-help="homeset-desktop"]` | `src/components/desktop-company-default.tsx` | Desktop is the style new people start on. Classic stays until an owner changes it. | optional: skipped when the target is not on screen |
| Step 3 of 3 | any | `[data-help="homeset-back"]` | `src/routes/settings.tsx` | Click Back to Me when you are done. | Next button |

Done message: Nice work!

#### Novice

- Desktop applies to people who join after the change. People already on a desk keep their style.

#### Expert

No tips or shortcuts.

## Module: ME (`me`)

### Screen: ME (`me`)

- Address: `/me`
- Content version: 1
- Purpose line: Your own homepage. Only you can see it.

#### Noob

First-visit greeting (once per content version): Welcome to CROK! I'm crok, your helper. This page is yours, and only you can see it. Want a 30-second look around?

The walkthrough has 11 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 11 | any | `[data-help="me-greeting"]` | `src/routes/me.index.tsx` | This is ME, your own corner. Nobody else in the shop sees your widgets, links or notes. | Next button |
| Step 2 of 11 | any | `[data-testid="me-grid"]` | `src/routes/me.index.tsx` | These cards are widgets: little tools you can keep or hide. | Next button |
| Step 3 of 11 | any | `[data-testid="widget-weather"]` | `src/routes/me.index.tsx` | Set your weather: click the location, type a city or ZIP, or tap Use my location. | optional: skipped when the target is not on screen |
| Step 4 of 11 | any | `[data-testid="widget-links"]` | `src/routes/me.index.tsx` | Keep your favorite websites here. Type a Name and an address, then click Add. | optional: skipped when the target is not on screen |
| Step 5 of 11 | any | `[data-testid="widget-feedback"]` | `src/routes/me.index.tsx` | Found a bug or have an idea? Tell us here. You can see what everyone else asked for too. | optional: skipped when the target is not on screen |
| Step 6 of 11 | any | `[data-testid="me-customize"]` | `src/routes/me.index.tsx` | Click Customize to choose which widgets show and in what order. | advances when you click the target |
| Step 7 of 11 | any | `[data-testid="me-customize-panel"]` | `src/routes/me.index.tsx` | Check a box to show a widget. Drag a row or use the arrows to move it. It saves itself; click Done when you're happy. | waits for `[data-testid="me-customize-panel"]` |
| Step 8 of 11 | any | `[data-testid="module-tabs"]` | `src/components/nav-rail.tsx` | Ready to work? The icons on the left open Estimate, Job, Time and the rest. The nine dots open every module and its pages. Me brings you back here. | kettle celebrates |
| Step 9 of 11 | any | `[data-help="page-split"]` | `src/components/page-split.tsx` | On a wide screen, Split asks which module opens next. Nothing opens until you pick. Esc cancels. Ctrl-click a menu link for the focused page. | optional: skipped when the target is not on screen |
| Step 10 of 11 | any | `[data-help="page-split"]` | `src/components/page-split.tsx` | Split sits on every page until no more fit. Beside this page puts the next one there. A new window uses the same sign-in. | optional: skipped when the target is not on screen |
| Step 11 of 11 | any | `[data-help="page-split"]` | `src/components/page-split.tsx` | A lock means the screen can hold more pages than this window. Widen the window, or zoom out with Ctrl+minus. Four pages is the maximum. | optional: skipped when the target is not on screen |

Done message: You're all set. Come back to ME any time.

#### Novice

- Customize saves as you go. Watch for Saved next to the button.
- Notes and Clock are off at first. Turn them on in Customize.
- Reset layout puts the widgets back but keeps your notes and links.
- The Settings widget opens your colors, catalogs and helper level.
- Drag a divider to resize. Swap and close sit on every page. Split on a page opens the next one beside it.
- Open in a new window, or Open on a screen when the browser can see it. Drag that window to a spare monitor.
- A locked Split row needs a wider window. Zoom out with Ctrl+minus when the screen is full. Four pages is the maximum.

#### Expert

Power tips:

- Press G to open every module. Esc closes it. Pin or unpin a module from that grid.
- Ctrl-click, Cmd-click, or middle-click a menu link to open it in the focused page.
- Type to filter the Split list. Arrow keys move. Enter opens the module. Esc adds nothing.
- Choose Open in a new window, or Open on a screen, then the module. That page keeps your sign-in.
- Locked Split rows unlock when the window widens. Ctrl+minus is for when the screen itself is full.
- Click Me at the bottom of the menu to get back here.
- The Clock widget can show a second time zone: Customize, then Clock, then Settings.
- Reorder from the keyboard: Tab to a row's ▲ / ▼ buttons.

Keyboard:

- `Ctrl/Cmd-click`: Open that menu link in the focused page, or a new page when there is room.
- `Ctrl+minus`: Zoom out so the screen can fit another Split page.

What's new (shown while the content version is at or below the item's version):

- v1: The Feedback widget lets you +1 what others asked for.

### Screen: My settings (`user-options`)

- Address: `/me/settings`
- Content version: 2
- Purpose line: Your personal settings. They change CROK only for you.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 1 step when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 1 | any | `[data-testid="settings-tabs"]` | `src/routes/me.index.tsx`, `src/routes/me.settings.tsx` | Profile, My Shift, Security, Workspace, Notifications and Integrations are tabs. Each one has its own settings and its own help. | Next button |

Done message: Nice work!

#### Novice

- Profile shows who you are signed in as. Everything you can change is on the other tabs.
- Everything here saves itself. Watch for Saved next to the heading.

#### Expert

Power tips:

- Set the helper per module on Workspace, under Helper, then Set per module.

#### Pane: shift (`user-options:shift`)

- Chosen by `?pane=shift` or `?tab=shift` in the address.
- Content version: 1
- Purpose line: The hours the Time grid shows for you. The shop sets the clock and overtime.

##### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 1 step when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 1 | any | `[data-help="opt-time"]` | `src/routes/me.settings.tsx` | Pick Day, Night or All for the Time grid. Drag the bar to set that shift. The shop's clock and overtime are on Shop desk settings. | Next button |

Done message: Nice work!

##### Novice

- This changes only what your Time grid shows. It does not change your hours or your overtime.

##### Expert

No tips or shortcuts.

#### Pane: security (`user-options:security`)

- Chosen by `?pane=security` or `?tab=security` in the address.
- Content version: 1
- Purpose line: Where you have signed in, how you confirm it is you, and your password.

##### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 1 step when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 1 | any | `[data-testid="account-security"]` | `src/routes/me.settings.tsx` | Signed-in devices, your sign-in methods and Change password are here. Saving a new password signs your other devices out. | Next button |

Done message: Nice work!

##### Novice

- Type the new password twice. It has to match.

##### Expert

No tips or shortcuts.

#### Pane: workspace (`user-options:workspace`)

- Chosen by `?pane=workspace` or `?tab=workspace` in the address.
- Content version: 1
- Purpose line: How CROK looks and behaves for you: palette, desktop style, Knapsack, catalogs and the helper.

##### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 4 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 4 | any | `[data-help="opt-appearance"]` | `src/routes/me.settings.tsx` | Pick a palette and a desktop style. Graphite and Classic are the way back. Color-blind safe sits on any palette. | Next button |
| Step 2 of 4 | any | `[data-help="opt-link-cubby"]` | `src/features/link-cubby/LinkCubbySettings.tsx` | Knapsack keeps shortcuts to pages you already open. Right-click and choose Open Knapsack. Alt+C does the same. | Next button |
| Step 3 of 4 | any | `[data-help="opt-catalogs"]` | `src/routes/me.settings.tsx` | Choose the catalogs the Material and Assembly editors open with. | Next button |
| Step 4 of 4 | any | `[data-help="opt-assistant"]` | `src/routes/me.settings.tsx` | Here's where you tell me how much to help: Noob, Novice, Expert or Off. Everything here saves itself. | kettle celebrates |

Done message: Nice work!

##### Novice

- A custom palette with hard-to-read text can't be saved. CROK tells you why.
- Color-blind safe strengthens lines and uses status colors that stay apart when red, green, and brown blend. The swatches show that set.
- Mint is a bottom panel and a menu. Switch back to Classic from that menu or from Desktop style.
- Mint workspaces are the numbered boxes on the panel. Each box keeps that desk's pages.
- Right-click a Menu row and choose Add to desktop. Icons show on the desktop. Right-click an icon to rename, remove, or drag it.
- Catalogs here are only the starting point. Each editor can still change them.
- Knapsack's right-click menu and sounds can be turned off here.

##### Expert

Power tips:

- Set the helper per module under Helper, then Set per module.

Keyboard:

- `Alt+C`: Open or close Knapsack. Shift+right-click keeps the browser menu.
- `Ctrl+Esc`: Open the Mint menu. Alt+` cycles pages. Ctrl+Alt+D shows the desktop. Super does the same as Ctrl+Esc when the browser allows it.
- `Ctrl+Alt+Left`: Switch to the previous Mint workspace. Ctrl+Alt+Right switches to the next.

#### Pane: notifications (`user-options:notifications`)

- Chosen by `?pane=notifications` or `?tab=notifications` in the address.
- Content version: 1
- Purpose line: Which manufacturing events notify you.

##### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 1 step when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 1 | any | `[data-help="mfg-notify-settings"]` | `src/components/mfg-notices.tsx` | Notifications picks manufacturing events. The bell stays on. Email is only an approval, a hold, or a late item. | Next button |

Done message: Nice work!

##### Novice

No tips.

##### Expert

No tips or shortcuts.

#### Pane: integrations (`user-options:integrations`)

- Chosen by `?pane=integrations` or `?tab=integrations` in the address.
- Content version: 1
- Purpose line: Chat on your own settings: how you show, how you ring, and browser notifications.

##### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 2 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 2 | any | `[data-help="opt-chat"]` | `src/routes/me.settings.tsx` | Roster shows you active or away. Incoming rings this browser or shows a banner. Prefer picks video or voice. | Next button |
| Step 2 of 2 | any | `[data-help="me-chat-notify"]` | `src/routes/me.settings.tsx` | Browser notifications stay off until you turn them on and this browser allows them. | Next button |

Done message: Nice work!

##### Novice

- These are the same settings as Chat, then Settings.

##### Expert

No tips or shortcuts.

### Screen: Feedback (`feedback`)

- Address: `/feedback`
- Content version: 2
- Purpose line: Bugs and ideas from everyone in the shop. +1 the ones you want most.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 3 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 3 | any | `[data-testid="feedback-counts"]` | `src/components/feedback-board.tsx` | These counts show how many items are open, planned and done. | Next button |
| Step 2 of 3 | any | `[data-help="feedback-tabs"]` | `src/components/feedback-board.tsx` | Switch between ideas, bugs and the rest here. | Next button |
| Step 3 of 3 | any | `[data-testid="feedback-list"]` | `src/components/feedback-board.tsx` | Click +1 on anything you want too. The most wanted rise to the top. | optional: skipped when the target is not on screen |

Done message: To post something new, use the Feedback box on your ME page.

#### Novice

- New feedback is posted from the Feedback widget on ME. Drop a file on the note and it stays with that note.

#### Expert

Power tips:

- Search matches the words in every item, open or closed.

### Screen: Approvals (`approvals`)

- Address: `/approvals`
- Content version: 1
- Purpose line: Six kinds of requests wait here for your approval: Timesheets, Expenses, Shop, Purchases, Estimates and PTO.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 2 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 2 | any | `[data-testid="approvals-list"]` | `src/routes/approvals.index.tsx` | Pick a kind: Timesheets, Expenses, Shop, Purchases, Estimates or PTO. Each row is something submitted for your approval. | Next button |
| Step 2 of 2 | any | `[data-testid="approval-item"]` | `src/routes/approvals.index.tsx` | Approve it, or reject it with a note so they can fix it. | optional: skipped when the target is not on screen |

Done message: Approved timesheets and expenses go to accounting. Rejected ones go back to the person who sent them.

#### Novice

- Tick several rows, then click the Approve button that shows the count, like Approve 3 selected, to clear them at once.

#### Expert

Power tips:

- Owner, Admin and Accounting can reopen an approved item; its ledger entry is reversed.

### Screen: Approval settings (`approval-settings`)

- Address: `/approvals/settings`
- Content version: 1
- Purpose line: Owner and admin choose who approves, and at what amount.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 2 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 2 | any | `[data-testid="approval-settings-tabs"]` | `src/components/approval-settings-desk.tsx` | Timesheets, Expenses, Purchases and Contract review each have their own tab. | Next button |
| Step 2 of 2 | any | `[data-testid="approval-level"]` | `src/components/approval-settings-desk.tsx` | Set the amount and the roles. Save levels keeps this tab. | optional: skipped when the target is not on screen |

Done message: People only see approvals their level allows, in their own shop.

#### Novice

- The Contract review tab holds the estimate sign-off bands that moved here from Estimate settings. The amounts you already saved stay.

#### Expert

Power tips:

- A purchasing role cannot be saved on a purchase level.

### Screen: My Files (`my-files`)

- Address: `/me/files`
- Content version: 1
- Purpose line: Your private files. Only you can see them, and they're stored encrypted in the shop.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 4 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 4 | any | `[data-help="files-upload"]` | `src/components/file-browser.tsx` | Click Upload, or drag files onto this page. | Next button |
| Step 2 of 4 | any | `[data-help="files-newfolder"]` | `src/components/file-browser.tsx` | Make folders to keep things tidy. | Next button |
| Step 3 of 4 | any | `[data-testid="cubby-files"]` | `src/components/file-browser.tsx` | Select a file, then Delete. It goes to Trash. Download, Cut, Copy, Paste and Rename are on the toolbar and the right-click menu. | optional: skipped when the target is not on screen |
| Step 4 of 4 | any | `[data-testid="cubby-trash"]` | `src/components/my-files.tsx` | Restore puts it back. Delete forever asks first. Until then, Trash still counts against your space. | optional: skipped when the target is not on screen |

Done message: Nice work!

#### Novice

- Big uploads can Pause and Resume.
- Office files open in the Apps editors.

#### Expert

Power tips:

- Search covers folder and file names.
- Icons view is better for photos. Details view lists them.

## Module: Material (`material`)

### Screen: Purchasing (`purchasing`)

- Address: `/purchasing`
- Content version: 1
- Purpose line: Fulfill purchase orders the Project Manager already approved.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 2 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 2 | any | `[data-testid="purchasing-list"]` | `src/components/purchasing-desk.tsx` | Open shows orders waiting to be priced, ordered, or received. Closed is finished work. | Next button |
| Step 2 of 2 | any | `[data-testid="purchase-order"]` | `src/components/purchasing-desk.tsx` | Open an order to record vendor quotes, place the PO, receive it, and store the paperwork. | optional: skipped when the target is not on screen |

Done message: Close the order when the whole thing has been received.

#### Novice

- Partial receipts are allowed. The order stays open until you close it.
- The order names the work order it feeds. Stock has no job.

#### Expert

Power tips:

- Purchasing does not approve. Approval stays on Approvals.

## Module: Estimate (`estimate`)

### Screen: Estimates (`estimates`)

- Address: `/estimates`
- Content version: 1
- Purpose line: Every estimate in the shop. Find one or start a new one.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 3 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 3 | any | `[data-help="est-finder"]` | `src/components/app-shell.tsx`, `src/routes/estimates.tsx` | Type a job number, name or client here to find an estimate. | optional: skipped when the target is not on screen |
| Step 2 of 3 | any | `[data-help="est-list"]` | `src/routes/estimates.tsx` | Or click any row to open it. Open estimates can still change; Purchased ones are locked. | Next button |
| Step 3 of 3 | any | `[data-help="nav-page-new"]` | `src/components/nav-flyout.tsx`, `src/components/nav-rail.tsx` | Starting fresh? Open the nine dots and click New estimate. | optional: skipped when the target is not on screen |

Done message: Nice work!

#### Novice

- The highlighted row is the last one you opened.
- The density toggle fits more rows on screen.
- Sort by date, or by status: won, then lost, then estimate.

#### Expert

Power tips:

- Search matches number, name and client at once.

Keyboard:

- `/`: Jump to the estimate finder

### Screen: New estimate (`new-estimate`)

- Address: `/new`
- Content version: 1
- Purpose line: Start a new bid. A name, a customer, and this estimate due date number it.

#### Noob

First-visit greeting (once per content version): Hi, I'm crok! Let's start an estimate. Name, customer, and due date number it. I'll point the way.

The walkthrough has 11 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 11 | any | `[data-help="est-name"]` | `src/components/new-estimate.tsx` | Type a name for the job, like Main St panel upgrade. Names you've used before pop up as you type. | advances when you input the target |
| Step 2 of 11 | any | `[data-help="est-client"]` | `src/components/new-estimate.tsx` | Now the customer. Start typing a name or client number and click the match in the list. | Next button |
| Step 3 of 11 | any | `[data-help="est-due"]` | `src/components/new-estimate.tsx` | Pick this estimate due date. The bid is numbered once the name, customer, and date are in. | Next button |
| Step 4 of 11 | any | `[data-help="est-number"]` | `src/components/new-estimate.tsx` | See the number? Saved. This estimate opens on its page, with the same Labor and Material tabs. | waits for `[data-help="est-number"][data-numbered="true"]`; kettle celebrates |
| Step 5 of 11 | any | `[data-help="est-desc"]` | `src/components/new-estimate.tsx` | Add a sentence or two about the scope. It's optional, but it helps the next person. | Next button |
| Step 6 of 11 | any | `[data-help="est-files"]` | `src/components/attachments.tsx` | Got drawings or a spec? Pick Upload. The file is scanned, then saved, up to 100 MB. You don't need any lines first. | Next button |
| Step 7 of 11 | any | `[data-help="est-line-tabs"]` | `src/components/line-items.tsx` | Price the work by tab: Labor, Material and the rest. Pick a tab to start. | optional: skipped when the target is not on screen |
| Step 8 of 11 | any | `[data-help="est-add-line"]` | `src/components/line-items.tsx` | Fill in Description, Qty, UOM and Cost, then click Add. Labor rates fill in from Lists. | optional: skipped when the target is not on screen |
| Step 9 of 11 | any | `[data-help="est-totals"]` | `src/components/new-estimate.tsx`, `src/components/totals-card.tsx` | Totals build here as you go: direct cost, overhead, profit and tax. | Next button |
| Step 10 of 11 | any | `[data-help="page-print"]` | `src/components/print-button.tsx` | When it's ready, Print turns it into a proposal with your letterhead and terms. | optional: skipped when the target is not on screen |
| Step 11 of 11 | any | `[data-help="page-print"]` | `src/components/print-button.tsx` | Accreditation logos (ISO, safety, trade) print in a header or footer strip. Change them per estimate in Print options. | optional: skipped when the target is not on screen |

Field hints (shown the first time a field gets focus):

- `[data-help="est-name"]`: What you call the job. You can change it any time.
- `[data-help="est-client"]`: Pick from the list. A client that isn't in CRM yet is kept, with a note.
- `[data-help="est-due"]`: The date this estimate is due. Change it later on the estimate while you can still edit it.
- `[data-help="est-desc"]`: The scope in plain words. It shows on the estimate.

Done message: Nice work, your estimate is started. Find it any time under Estimate.

#### Novice

- A name, a customer, and this estimate due date number the estimate. Description can wait.
- Pick the client from the list. Not in CRM yet? Your text stays and a note says so.
- Saving… shows while it numbers. Then you get Saved, estimate #N, or Save failed — retry.
- Files attach to the job, not to a line, so upload before you price if you like.

#### Expert

Power tips:

- Type the client number and pick it. It's faster than the name.
- Overhead, profit, tax and the letterhead come from Estimate Settings, so set them once.

Keyboard:

- `N`: New estimate (planned, not built yet)

What's new (shown while the content version is at or below the item's version):

- v1: A client that isn't in CRM is no longer wiped. You get a note instead.

### Screen: Estimate desk (`estimate-desk`)

- Address: `/jobs`
- Content version: 11
- Purpose line: Build and price one estimate, publish it, and turn the winner into a job.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 9 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 9 | any | `[data-testid="estimate-tab-job-info"]` | `src/components/estimate-desk-tabs.tsx` | Info has the name, customer, due date, description, files and the PM. Schedule, Markup and the cost tabs sit beside it. | Next button |
| Step 2 of 9 | any | `[data-help="est-line-tabs"]` | `src/components/line-items.tsx` | Price the work one tab at a time: Labor, Material and so on. | optional: skipped when the target is not on screen |
| Step 3 of 9 | any | `[data-help="est-add-line"]` | `src/components/line-items.tsx` | Fill in a line and click Add. A section's summary sits under its header in Line items. | optional: skipped when the target is not on screen |
| Step 4 of 9 | any | `[data-help="est-line-tabs"]` | `src/components/line-items.tsx` | Don't skip the Material tab. It's the catalog items the job needs, and it's usually a big piece of the price. | optional: skipped when the target is not on screen |
| Step 5 of 9 | any | `[data-help="est-add-line"]` | `src/components/line-items.tsx` | On Material, pick a catalog and type in Filter parts. A kit fills from its sub-parts. Enter the Qty and click Add. | optional: skipped when the target is not on screen |
| Step 6 of 9 | any | `[data-help="est-add-line"]` | `src/components/line-items.tsx` | Need to fix one? Click the line to change its description, Qty or cost, then save. The trash button deletes it. Ext is Qty times Cost. | optional: skipped when the target is not on screen |
| Step 7 of 9 | any | `[data-help="est-totals"]` | `src/components/new-estimate.tsx`, `src/components/totals-card.tsx` | Totals update as you go. Material adds into Direct, then Business Multiplier, Overhead, Profit and Tax mark it up. By section lists each section. | optional: skipped when the target is not on screen |
| Step 8 of 9 | any | `[data-help="desk-co"]` | `src/routes/jobs.$ref.tsx` | After purchase, changes go in Change orders, not the original price. | optional: skipped when the target is not on screen; shown when: the estimate is purchased |
| Step 9 of 9 | any | `[data-testid="revisions-header"]` | `src/components/revisions-panel.tsx` | Revisions opens the drawer. Publish revision submits this bid, Accept copies it into a job, and View / Print opens its proposal. | optional: skipped when the target is not on screen; kettle celebrates |

Done message: Nice work!

#### Novice

- Your working copy isn't a revision until you Publish it.
- An accepted estimate cannot be edited. Create revision opens a new copy for lines, costs, notes, files, or terms.
- Accept asks for the industry. It builds the job folders and can't be changed later.
- Material lines come from the Material editor, and Labor rates from Lists. A part missing from the list? Add it in Material first.
- On Builder, each shell is a tile. Click it to edit parts and labor in the Builder working copy. Ask the helper for the builder walkthrough.

#### Expert

Power tips:

- Add a note to each revision (bid day, add-alt) so the history reads clearly.
- Material Slicer opens its pop-out. Close returns to the previous tab. It stays before Builder, and the open tab stays in the address.

What's new (shown while the content version is at or below the item's version):

- v11: Builder is the last tab. Place catalog parts, draw links, then Save to estimate.

#### Pane: job-info (`estimate-desk:job-info`)

- Chosen by `?pane=job-info` or `?tab=job-info` in the address.
- Content version: 1
- Purpose line: The estimate's name, customer, due date, description, files and project manager.

##### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 2 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 2 | any | `[data-help="desk-header"]` | `src/routes/jobs.$ref.tsx` | Name, customer, due date, description, files and the PM are here. Save keeps the edits. | Next button |
| Step 2 of 2 | any | `[data-testid="revisions-header"]` | `src/components/revisions-panel.tsx` | Revisions is in the header. Publish revision submits this bid and Accept copies it into a job. | optional: skipped when the target is not on screen |

Done message: Nice work!

##### Novice

- A submitted or accepted estimate is read only. Create revision opens an editable copy.

##### Expert

No tips or shortcuts.

#### Pane: builder (`estimate-desk:builder`)

- Chosen by `?pane=builder` or `?tab=builder` in the address.
- Content version: 1
- Purpose line: Draw the estimate: place catalog parts in shells, link them, then save the result onto the estimate's lines.

##### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 4 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 4 | any | `[data-testid="builder-library"]` | `src/components/estimate-builder.tsx` | Find a part in the library, then drag it onto the canvas or click Place. With no shell yet, the Builder makes Shell 1. | Next button |
| Step 2 of 4 | any | `[data-help="builder-add-shell"]` | `src/components/estimate-builder.tsx` | Add shell makes a shell directly. For the full tree, Add area, then select it and click Add system, Add zone and Add shell. | optional: skipped when the target is not on screen; shown when: the estimate can be edited |
| Step 3 of 4 | any | `[data-testid="builder-canvas"]` | `src/components/estimate-builder-canvas.tsx`, `src/components/estimate-builder.tsx` | Click a shell tile to open it. Drag a tile to move it. Links show how the shells connect. | Next button |
| Step 4 of 4 | any | `[data-help="builder-save"]` | `src/components/estimate-builder.tsx` | Save to estimate writes the Builder's shells onto the estimate's lines. Until then edits stay in the Builder working copy. | kettle celebrates |

Done message: Nice work!

##### Novice

- A locked or submitted estimate opens the Builder read only. Add shell and Place are hidden.

##### Expert

Power tips:

- Load estimate lines rebuilds the shells from the estimate's lines.

### Screen: Material (`material`)

- Address: `/material`
- Content version: 2
- Purpose line: The price catalog: what you buy, what it costs, and who sells it.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 5 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 5 | any | `[data-help="mat-catalog"]` | `src/routes/material.tsx` | Pick a price catalog that is in use, or All. All searches those catalogs. Retired catalogs are view only. | Next button |
| Step 2 of 5 | any | `[data-help="mat-search"]` | `src/routes/material.tsx` | Type a part number or description. With All, nothing lists until you type at least 2 characters. | Next button |
| Step 3 of 5 | any | `[data-help="mat-list"]` | `src/routes/material.tsx` | Click a part to edit it. | Next button |
| Step 4 of 5 | any | `[data-help="mat-form"]` | `src/routes/material.tsx` | Or fill in a new one. Only Description is required. | Next button |
| Step 5 of 5 | any | `[data-help="mat-save"]` | `src/routes/material.tsx` | Click Add (or Update when you're editing). | kettle celebrates |

Done message: Nice work!

#### Novice

- •••• means your role can't see that price.
- Price import holds a price list until someone Approves it.
- Purge unused removes every price catalog except PARTLIST, SpecialPricing, and GVOSS All Templates. It asks for your password and your default sign-in method.
- Types are company-wide. Use Untyped for blanks, and change a type on the row.
- All catalogs names each row. Color is a second cue, not the only one.

#### Expert

Power tips:

- Search also matches the manufacturer part number.
- Set default catalogs in ME, then Settings.

### Screen: Material (`assembly`)

- Address: `/assemblies`
- Content version: 2
- Purpose line: Sub-parts live on the Material screen, in the same price catalogs.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 3 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 3 | any | `[data-help="mat-list"]` | `src/routes/material.tsx` | On Material, expand an item to see its sub-parts, qty, and cost. | Next button |
| Step 2 of 3 | any | `[data-help="mat-form"]` | `src/routes/material.tsx` | Edit the item. Add, change, or remove sub-parts there. | Next button |
| Step 3 of 3 | any | `[data-help="mat-save"]` | `src/routes/material.tsx` | Save sub-parts. Clearing the last one asks you to confirm. | optional: skipped when the target is not on screen; kettle celebrates |

Done message: Nice work!

#### Novice

- Any catalog item can gain sub-parts. Clearing them makes it a plain item again.

#### Expert

Power tips:

- A locked item stays read only until someone who can unlock it does.

### Screen: T&C editor (`terms`)

- Address: `/terms`
- Content version: 1
- Purpose line: Shop terms and conditions. They print with proposals.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 5 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 5 | any | `[data-help="terms-new"]` | `src/routes/terms.tsx` | Click New T&C. | Next button |
| Step 2 of 5 | any | `[data-help="terms-title"]` | `src/routes/terms.tsx` | Name it, like Standard terms. | Next button |
| Step 3 of 5 | any | `[data-help="terms-body"]` | `src/routes/terms.tsx` | Paste or type the terms. | Next button |
| Step 4 of 5 | any | `[data-help="terms-save"]` | `src/routes/terms.tsx` | Click Create T&C to keep it. | Next button |
| Step 5 of 5 | any | `[data-help="terms-default"]` | `src/routes/terms.tsx` | Click Set as default so new estimates use it. | optional: skipped when the target is not on screen; kettle celebrates |

Done message: Nice work!

#### Novice

- Estimate Settings can pick a different sheet for one proposal.

#### Expert

Power tips:

- Keep one sheet per customer type: public, private, service.

### Screen: Score cards (`scorecards`)

- Address: `/scorecards`
- Content version: 1
- Purpose line: Decide whether a bid is worth estimating, by scoring the bid packet.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 4 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 4 | any | `[data-help="score-ingest"]` | `src/components/bid-packet.tsx` | Drop the bid packet here: one file or several. Give it a name. | Next button |
| Step 2 of 4 | any | `[data-help="score-industry"]` | `src/routes/scorecards.tsx` | Highlight an industry and a card below. Queue for GPU uses that card. | Next button |
| Step 3 of 4 | any | `[data-help="score-result"]` | `src/components/bid-packet.tsx` | CROK reads the packet and shows what matched and what's missing. | optional: skipped when the target is not on screen |
| Step 4 of 4 | any | `[data-help="score-decide"]` | `src/routes/scorecards.tsx` | Click Complete estimate to bid it, or Pass. | optional: skipped when the target is not on screen |

Done message: Nice work!

#### Novice

- Reading a packet waits its turn on the shop's GPU. Big packets take longer.
- Cards are the shop standard. Editing one needs an admin or estimator.

#### Expert

Power tips:

- Show scanned text lets you check what the reader saw.

### Screen: Settings (`settings`)

- Address: `/print-options`
- Content version: 6
- Purpose line: How this shop numbers estimates and what a new proposal prints. Markup is set on each estimate.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 7 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 7 | any | `[data-help="po-terms"]` | `src/routes/print-options.tsx` | Open Proposal. Pick the terms that print on proposals. | Next button |
| Step 2 of 7 | any | `[data-testid="estimate-settings-tab-letterhead"]` | `src/routes/print-options.tsx` | Open Letterhead. Click the logo for your letterhead. Owner or admin: Remove asks before a logo leaves the library. | Next button |
| Step 3 of 7 | any | `[data-testid="estimate-settings-tab-number"]` | `src/routes/print-options.tsx` | Open Numbering. Owner or admin: set the next estimate number and an optional prefix. The preview is the next number. Click Save number format. | Next button |
| Step 4 of 7 | any | `[data-testid="estimate-settings-tab-accreditation"]` | `src/routes/print-options.tsx` | Open Accreditation. Logos start from the admin default. Tap a logo to turn it on or off, pick header or footer, or Reset to default. | optional: skipped when the target is not on screen |
| Step 5 of 7 | any | `[data-testid="estimate-settings-tab-accreditation"]` | `src/routes/print-options.tsx` | Owner or admin: upload ISO, safety and trade logos, tick which are on by default, pick header or footer, then Save defaults. | optional: skipped when the target is not on screen; shown when: owner or admin |
| Step 6 of 7 | any | `[data-testid="estimate-settings-tab-rates"]` | `src/routes/print-options.tsx` | Open Rates. Added PM Inhouse and Added PM Field are percents of hours that a draft estimate adds. 10 means 10%. | Next button |
| Step 7 of 7 | any | `[data-help="po-save"]` | `src/routes/print-options.tsx` | On Proposal or Letterhead, click Save settings to keep them. Numbering has its own Save number format, and Accreditation saves as you go. | kettle celebrates |

Done message: Nice work!

#### Novice

- Saving updates shop defaults. Draft estimates pick up overhead, profit, tax, and MISC. Submitted work and jobs stay.
- Letterhead already on an estimate stays until that estimate is edited.
- Accreditation changes for one estimate save right away.
- The next estimate number only moves forward. Job numbers are on Jobs, Settings, and a job that already has a number keeps it.

#### Expert

Power tips:

- Upload a letterhead and click Make default for all new proposals.

### Screen: Proposal (`proposal`)

- Address: `/print`
- Content version: 1
- Purpose line: The proposal as the customer will see it.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

No walkthrough. The menu shows no Show me how button.

Done message: Nice work!

#### Novice

- Print opens your browser's print box. Pick a printer, or Save as PDF.

#### Expert

Power tips:

- Ctrl+P or ⌘+P works too.

### Screen: Tab lists (`lists`)

- Address: `/lists`
- Content version: 2
- Purpose line: Shop rates for each estimate tab, like the Journeyman labor rate.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 5 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 5 | any | `[data-help="lists-tabs"]` | `src/routes/lists.tsx` | Pick the tab: Labor, Equipment and so on. Add tab is the plus on that row. | Next button |
| Step 2 of 5 | any | `[data-help="lists-rows"]` | `src/routes/lists.tsx` | Click a row to change it. | optional: skipped when the target is not on screen; shown when: the tab has items |
| Step 3 of 5 | any | `[data-testid="lists-add"]` | `src/routes/lists.tsx` | Click Add item (the plus above the rows) to start a new line. That opens the form. | optional: skipped when the target is not on screen; advances when you click the target |
| Step 4 of 5 | any | `[data-help="lists-form"]` | `src/routes/lists.tsx` | Fill in Code, Name, UOM and Unit cost. | optional: skipped when the target is not on screen; waits for `[data-help="lists-form"]`; shown when: the form is open |
| Step 5 of 5 | any | `[data-help="lists-save"]` | `src/routes/lists.tsx` | Click Add item (or Update item). New estimate lines use it right away. | optional: skipped when the target is not on screen; waits for `[data-help="lists-form"]`; kettle celebrates; shown when: the form is open |

Done message: Nice work!

#### Novice

- The list is shared by the shop. A new line uses the rate you see here.
- Changing a rate doesn't change lines already on an estimate.
- Material lives in the Material editor, not here.
- A Chief Estimator or higher can rename a tab, or delete one that has no items. Type YES. Labor stays, because hour rates use it.

#### Expert

Power tips:

- Keep codes short, like LAB-001, so they're quick to pick on a line.

What's new (shown while the content version is at or below the item's version):

- v2: Rename and Delete sit on the tab row for a Chief Estimator or higher. Both ask for YES. Delete only works when the tab has no items. Labor stays.

### Screen: Diagnostics (`diagnostics`)

- Address: `/diagnostics`
- Content version: 1
- Purpose line: Database, system, and signed-in users. The page opens on System. Red means something needs attention.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

No walkthrough. The menu shows no Show me how button.

Done message: Nice work!

#### Novice

- The dot on Diagnostics mirrors this board.
- Authenticated Users lists MFA status. Reset and Remove people stay in CROKPIT for the owner.
- Dependencies lists each service, how fast it answered, and which modules it affects.

#### Expert

No tips or shortcuts.

### Screen: Deploys (`deploys`)

- Address: `/diagnostics/deploys`
- Content version: 3
- Purpose line: What is running, what was deployed, and whether the database is caught up.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

No walkthrough. The menu shows no Show me how button.

Done message: Nice work!

#### Novice

- Times follow this device. A running deploy refreshes its log every few seconds.
- Timeline is one chart: Live grows a % bar as work runs, Day to 30d show history, Patterns marks slow stages. Hosts shows each container.
- Developer queues a local coder job. The result is a branch and a pull request. Nothing on this tab merges.

#### Expert

Power tips:

- Commits waiting on main show only when a read-only GitHub token is set on the server.

## Module: Expense (`expense`)

### Screen: Expense (`expense`)

- Address: `/expense`
- Content version: 1
- Purpose line: Put a receipt on the job it was for.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 5 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 5 | any | `[data-help="exp-job"]` | `src/routes/expense.tsx` | Pick the job you bought this for. | Next button |
| Step 2 of 5 | any | `[data-help="exp-file"]` | `src/routes/expense.tsx` | Choose the receipt photo or PDF. | Next button |
| Step 3 of 5 | any | `[data-help="exp-add"]` | `src/routes/expense.tsx` | Click Add. CROK reads it for you. | Next button |
| Step 4 of 5 | any | `[data-help="exp-queue"]` | `src/routes/expense.tsx` | Check the vendor, total and category, then click Accept to post it to the job. | optional: skipped when the target is not on screen |
| Step 5 of 5 | any | `[data-help="exp-posted"]` | `src/routes/expense.tsx` | Posted receipts show under On jobs. | optional: skipped when the target is not on screen; kettle celebrates |

Done message: Nice work!

#### Novice

- Needs review means the reader wasn't sure of the vendor, so type it in.
- A receipt is a cost on the job, not a bid line.

#### Expert

Power tips:

- Skip leaves a receipt in the queue for later.

## Module: Sandbox (`storage`)

### Screen: Storage (`storage`)

- Address: `/storage`
- Content version: 1
- Purpose line: Send a file to anyone, safely: it's locked with a password and deletes itself.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 5 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 5 | any | `[data-help="drop-file"]` | `src/components/drop-card.tsx` | Choose the file to send. | Next button |
| Step 2 of 5 | any | `[data-help="drop-desc"]` | `src/components/drop-card.tsx` | Say what it is. | Next button |
| Step 3 of 5 | any | `[data-help="drop-pass"]` | `src/components/drop-card.tsx` | Make a password (8+ characters). Send it to the person separately, by text or phone. | Next button |
| Step 4 of 5 | any | `[data-help="drop-days"]` | `src/components/drop-card.tsx` | Pick how long it stays. | Next button |
| Step 5 of 5 | any | `[data-help="drop-submit"]` | `src/components/drop-card.tsx` | Click Drop. | kettle celebrates |

Done message: Nice work!

#### Novice

- Expired drops delete themselves.
- How it works? explains what the other person sees.

#### Expert

Power tips:

- Pick the shortest Keep time that works.

## Module: Job (`job`)

### Screen: Jobs (`field`)

- Address: `/field`
- Content version: 2
- Purpose line: Your jobs and their files. Financials is there for people who run the job.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 8 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 8 | any | `[data-testid="jobs-expand"]` | `src/routes/field.index.tsx` | The jobs list is tucked away. Click Show jobs list, the Jobs tab on the left, to bring it back. Then click Show me how again for the list steps. | optional: skipped when the target is not on screen; shown when: the jobs list is hidden |
| Step 2 of 8 | any | `[data-testid="job-list-controls"]` | `src/routes/field.index.tsx` | My jobs shows the jobs you're on. All jobs shows everything, by year. | optional: skipped when the target is not on screen; shown when: the jobs list is showing |
| Step 3 of 8 | any | `[data-help="job-filter"]` | `src/routes/field.index.tsx` | Type a job number, name or client to find it. | optional: skipped when the target is not on screen; shown when: the jobs list is showing |
| Step 4 of 8 | any | `[data-help="job-list"]` | `src/routes/field.index.tsx` | Click a job to open its folders. | optional: skipped when the target is not on screen; shown when: the jobs list is showing |
| Step 5 of 8 | any | `[data-help="job-folders"]` | `src/components/file-browser.tsx` | Folders on the left, files on the right. Right-click for cut, copy and paste. | optional: skipped when the target is not on screen |
| Step 6 of 8 | any | `[data-help="job-add-files"]` | `src/components/file-browser.tsx` | Click Upload, or drop files, to add them to the open folder. | optional: skipped when the target is not on screen |
| Step 7 of 8 | any | `[data-help="job-checkout"]` | `src/components/file-browser.tsx` | Going to edit a file? Right-click it and choose Check out, then Check in the new version. The Status column shows who has it. | optional: skipped when the target is not on screen |
| Step 8 of 8 | any | `[data-help="job-financials"]` | `src/components/job-financials.tsx` | Financials shows order, cost, and contribution. A question mark explains each line. | optional: skipped when the target is not on screen |

Done message: Nice work!

#### Novice

- Latest is the version in use. Older ones stay underneath.
- All Jobs shows every job, not just yours.
- Financials is for this job's project manager, a manager, an admin, or an owner.
- The star is your favorite. Pie opens financials. Info and Notes sit on the row.

#### Expert

Power tips:

- Drop several files at once on a folder.
- Not tracked yet means that figure is not stored. It is never shown as zero.

What's new (shown while the content version is at or below the item's version):

- v2: Financials lists order, cost, and contribution. Favorites sort to the top of the job list.

### Screen: All Jobs (`field-all`)

- Address: `/field?tab=jobs`
- Content version: 2
- Purpose line: Every job in the shop, its files, and financials for people who run the job.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 4 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 4 | any | `[data-help="job-filter"]` | `src/routes/field.index.tsx` | Type a job number, name or client to find it. | Next button |
| Step 2 of 4 | any | `[data-help="job-year"]` | `src/routes/field.index.tsx` | Older job? Change the year. | optional: skipped when the target is not on screen |
| Step 3 of 4 | any | `[data-help="job-list"]` | `src/routes/field.index.tsx` | Click a job to open its folders. | optional: skipped when the target is not on screen |
| Step 4 of 4 | any | `[data-help="job-folders"]` | `src/components/file-browser.tsx` | Folders on the left, files on the right. Right-click for cut, copy and paste. | optional: skipped when the target is not on screen |

Done message: Nice work!

#### Novice

- Latest is the version in use. Older ones stay underneath.
- Financials is for this job's project manager, a manager, an admin, or an owner.

#### Expert

Power tips:

- The folders, cost codes and starter files a new job gets are set in Jobs, Settings.
- Not tracked yet means that figure is not stored. It is never shown as zero.

What's new (shown while the content version is at or below the item's version):

- v2: Financials and the row icons are on every job. Favorites sort to the top.

## Module: CRM (`crm`)

### Screen: CRM (`crm`)

- Address: `/crm`
- Content version: 1
- Purpose line: Clients, their people, notes and follow-ups, and every bid from lead to won or lost.

#### Noob

First-visit greeting (once per content version): Hi, I'm crok! This is where clients and bids live before they become jobs. Want a quick tour?

The walkthrough has 6 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 6 | any | `[data-help="crm-new-account"]` | `src/components/crm-desk.tsx` | Start with New account for each client. Add their people with phones, emails and a role. | optional: skipped when the target is not on screen |
| Step 2 of 6 | any | `[data-help="crm-new-opp"]` | `src/components/crm-desk.tsx` | New opportunity is a bid you're chasing. It starts as a Lead. | optional: skipped when the target is not on screen |
| Step 3 of 6 | any | `[data-help="crm-pipeline"]` | `src/components/crm-desk.tsx` | Drag a card from Lead to Quoted, Won or Lost. On a phone, press and hold the card first. Won and Lost ask why. | optional: skipped when the target is not on screen |
| Step 4 of 6 | any | `[data-help="crm-views"]` | `src/components/crm-desk.tsx` | Switch to List, Accounts, My follow-ups or Dashboard here. | Next button |
| Step 5 of 6 | any | `[data-help="crm-followups"]` | `src/components/crm-desk.tsx` | My follow-ups is your to-do list. Drag the grip to put them in order and tick them off when done. | optional: skipped when the target is not on screen |
| Step 6 of 6 | any | `[data-help="crm-client-work"]` | `src/components/crm-desk.tsx` | On a client's page you'll see their estimates, jobs and change orders in one place. | optional: skipped when the target is not on screen; kettle celebrates |

Done message: That's it. Open a client any time to log a call or a note.

#### Novice

- Link an opportunity to its estimate and it moves to Quoted on its own.
- Drag contacts on a client's page so the person you call first is on top.
- A task can be assigned to someone else in the shop; it shows on their follow-ups.

#### Expert

Power tips:

- Every open bid should have a next task. Bids without one are listed on My follow-ups.
- Keyboard drag: focus a card or grip, press Space, use the arrows, then Space to drop.

## Module: Chat (`chat`)

### Screen: Chat (`chat`)

- Address: `/chat`
- Content version: 1
- Purpose line: Company channels with topics, plus private shop threads and calls.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 9 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 9 | any | `[data-help="chat-channels"]` | `src/components/chat-board.tsx` | Channels are the company board. Open one to see its topics. | Next button |
| Step 2 of 9 | any | `[data-help="chat-search"]` | `src/components/shop-chat.tsx` | Search finds messages you can already see. A private channel stays out until you are in it. | Next button |
| Step 3 of 9 | any | `[data-help="chat-topics"]` | `src/components/chat-board.tsx` | A topic is one conversation. Start topic opens one. Reply stays in it. | optional: skipped when the target is not on screen |
| Step 4 of 9 | any | `[data-help="chat-new"]` | `src/components/shop-chat.tsx` | New starts a private thread with someone in the shop. | Next button |
| Step 5 of 9 | any | `[data-help="chat-threads"]` | `src/components/shop-chat.tsx` | Pick a person and click Message, or pick a few and click Group. Your chats list here. | Next button |
| Step 6 of 9 | any | `[data-help="chat-compose"]` | `src/components/shop-chat.tsx` | Type and press Send. | optional: skipped when the target is not on screen |
| Step 7 of 9 | any | `[data-help="chat-topic-compose"]` | `src/components/chat-board.tsx` | A reply stays in the open topic. | optional: skipped when the target is not on screen |
| Step 8 of 9 | any | `[data-help="chat-call"]` | `src/components/shop-chat.tsx` | The phone and camera buttons start a voice or video call (one-on-one only). | optional: skipped when the target is not on screen |
| Step 9 of 9 | any | `[data-help="chat-group-call"]` | `src/components/shop-chat.tsx` | In a group thread, Group call starts a meeting when group video is on. | optional: skipped when the target is not on screen |

Done message: Nice work!

#### Novice

- Calls ring this browser. Change that in Chat Settings.
- Join a public channel before you start a topic or reply.

#### Expert

Power tips:

- Name group chats so they're easy to find.
- Group meetings need the video server. One-to-one calls do not.
- Owners and admins can rename a topic or move a message to another topic.

### Screen: Chat settings (`chat-settings`)

- Address: `/chat-settings`
- Content version: 1
- Purpose line: How chat shows you and rings you.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 5 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 5 | any | `[data-help="chatset-roster"]` | `src/routes/chat-settings.tsx` | Show as active or away to the shop. | Next button |
| Step 2 of 5 | any | `[data-help="chatset-ring"]` | `src/routes/chat-settings.tsx` | Ring this browser, or just show a banner. | Next button |
| Step 3 of 5 | any | `[data-help="chatset-prefer"]` | `src/routes/chat-settings.tsx` | Pick video or voice for your calls. | Next button |
| Step 4 of 5 | any | `[data-help="chatset-notify"]` | `src/routes/chat-settings.tsx` | Browser notifications stay off until you turn them on and allow them here. | Next button |
| Step 5 of 5 | any | `[data-help="chatset-save"]` | `src/routes/chat-settings.tsx` | A change saves on its own. Saved shows here. | kettle celebrates |

Done message: Nice work!

#### Novice

- These settings are yours only.

#### Expert

No tips or shortcuts.

## Module: Time (`time`)

### Screen: Time (`time`)

- Address: `/time`
- Content version: 1
- Purpose line: Put your hours on the right job, then submit the week.

#### Noob

First-visit greeting (once per content version): Hi, I'm crok! This is where your hours go. A minute of setup and you'll log time in seconds. Want me to walk you through it?

The walkthrough is split by screen width (phones and tablets are under 1024px). Desktop shows 8 steps, mobile shows 9.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 8 | desktop | `[data-help="time-week"]` | `src/components/time-sheet.tsx` | This is your week. ST is straight time out of 40, and OT is overtime. Prev and Next change weeks. | Next button |
| Step 2 of 8 | desktop | `[data-help="time-days"]` | `src/components/time-mobile.tsx`, `src/components/time-sheet.tsx` | Click the day you're entering time for. A day's box gets a highlighted outline once it reaches 8 hours. | advances when you click the target |
| Step 3 of 8 | desktop | `[data-help="time-jobs"]` | `src/components/time-sheet-board.tsx` | Your jobs are here. Favorites shows the ones you starred. All jobs shows everything; ☆ stars a job. | Next button |
| Step 4 of 8 | desktop | `[data-help="time-grid"]` | `src/components/time-sheet-board.tsx` | Pick the job, category and cost code, then click the first quarter of your day, like 6:00 AM. It lights up as your start. | Next button |
| Step 5 of 8 | desktop | `[data-help="time-grid"]` | `src/components/time-sheet-board.tsx` | Click the last quarter you worked, like 3:00 PM. Every quarter through it is saved. Esc, or the start again, cancels. | Next button |
| Step 6 of 8 | desktop | `[data-help="time-grid"]` | `src/components/time-sheet-board.tsx` | Took a lunch? Double-click each quarter you were off, 12:00 to 12:45. The day splits in two. Touch: press and hold. Double-click an empty one to add it. | Next button |
| Step 7 of 8 | desktop | `[data-help="time-day-list"]` | `src/components/time-sheet-board.tsx` | Saved! Entries and the day's totals update as you click. Remove still deletes a whole entry. | kettle celebrates |
| Step 8 of 8 | desktop | `[data-help="time-submit"]` | `src/components/time-mobile.tsx`, `src/components/time-sheet.tsx` | When the week is done, click Submit week, check the totals, then Confirm submit. It locks the week. | Next button |
| Step 1 of 9 | mobile | `[data-help="time-clock"]` | `src/components/time-mobile.tsx` | Starting work now? Pick your job or task and a category, then tap Clock in now. Tap Clock out when you stop. | Next button |
| Step 2 of 9 | mobile | `[data-help="time-days"]` | `src/components/time-mobile.tsx`, `src/components/time-sheet.tsx` | Entering time for another day? Tap the day. The arrows change the week. | Next button |
| Step 3 of 9 | mobile | `[data-help="time-add"]` | `src/components/time-mobile.tsx` | Tap Add time to type in hours you already worked. | optional: skipped when the target is not on screen; advances when you click the target |
| Step 4 of 9 | mobile | `[data-help="time-form-job"]` | `src/components/time-mobile.tsx` | Pick the job. Tasks (no job) are at the bottom and don't need a category. | optional: skipped when the target is not on screen |
| Step 5 of 9 | mobile | `[data-help="time-form-mode"]` | `src/components/time-mobile.tsx` | Choose Start & end if you know the times, or Hours if you only know the total. | optional: skipped when the target is not on screen |
| Step 6 of 9 | mobile | `[data-help="time-form-pay"]` | `src/components/time-mobile.tsx` | Leave Straight time on unless this is overtime. | optional: skipped when the target is not on screen |
| Step 7 of 9 | mobile | `[data-help="time-form-save"]` | `src/components/time-mobile.tsx` | Tap Save time. Done! It shows on the day above. | optional: skipped when the target is not on screen; kettle celebrates |
| Step 8 of 9 | mobile | `[data-help="time-entries"]` | `src/components/time-mobile.tsx` | Made a mistake? Tap Edit, or tap Delete and then Tap to delete. | optional: skipped when the target is not on screen |
| Step 9 of 9 | mobile | `[data-help="time-submit"]` | `src/components/time-mobile.tsx`, `src/components/time-sheet.tsx` | End of the week: Submit week…, then Confirm submit. After that the week is read only. | optional: skipped when the target is not on screen |

Field hints (shown the first time a field gets focus):

- `[data-help="time-hours-toggle"]`: Worked early or late? All hours shows the whole day.
- `[data-help="time-form-hours"]`: Quarter hours work: 7.5 or 8.25. From 0.25 to 16.
- `[data-help="time-form-end"]`: Worked past midnight? Save two entries, one before and one after midnight.

Done message: That's it. Job, category, cost code, then the start and the stop. You've got this.

#### Novice

- (desktop) Enter the whole day in two clicks, first and last quarter, then double-click lunch or personal time to take it out.
- (desktop) Your job, category and cost code stay picked after a save, so the next span is quick.
- (desktop) Drag a box by its grip, drag the corner to resize, and pin to lock it. Reset layout puts the four boxes back in a row.
- (desktop) Can't see 5:00 AM? All hours opens the whole day.
- Star ☆ your everyday jobs so Favorites stays short.
- Submit week locks the week. Straight time balances to 40, and overtime stays separate.
- (mobile) Delete asks twice on a phone: Delete, then Tap to delete.

#### Expert

Power tips:

- (desktop) Quarters used by another entry are skipped when you fill a span, so lay the day down first and fix the gaps after.
- (desktop) You can still drag a job or category onto the grid, and drag either end of a marked block to stretch it.
- The shop's AM/PM or military clock is under Settings on the shop desk. The hours your Time grid shows are under ME, then Settings, then My Shift.
- (mobile) Hours mode is the fastest way in when you already know the total.

Keyboard:

- `← / →`: Previous or next week (planned, not built yet)
- `T`: This week (planned, not built yet)
- `1–7`: Pick Monday to Sunday (planned, not built yet)
- `Enter / Space`: On a quarter: mark the start, then the last quarter
- `Shift+Enter / Delete`: On a quarter: add or remove just that quarter
- `Esc`: Cancel a marked start

What's new (shown while the content version is at or below the item's version):

- v1: Phones and tablets get tap-only time entry with Clock in and Clock out.

### Screen: Time settings (`time-settings`)

- Address: `/time/settings`
- Content version: 1
- Purpose line: The hours the Time grid shows for you. The shop sets the clock and overtime.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 1 step when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 1 | any | `[data-help="timeset-hours"]` | `src/components/time-rules.tsx` | Pick Day, Night or All for the Time grid. Drag the bar to set that shift. | kettle celebrates |

Done message: Nice work!

#### Novice

- The week start, the day length and overtime belong to the shop.

#### Expert

Power tips:

- Owner and Admin set them on Shop desk settings, under Time.

## Module: Labor (`labor`)

### Screen: Labor & Resources (`labor`)

- Address: `/labor`
- Content version: 2
- Purpose line: See who is on which job, how full the shop is, and how that compares with hours clocked.

#### Noob

First-visit greeting (once per content version): Hi, I'm crok! This is Labor & Resources. Want a quick look at the board?

The walkthrough has 4 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 4 | any | `[data-help="labor-tabs"]` | `src/components/labor-desk.tsx` | Board is the schedule. Utilization is how full the shop is. Planned vs actual compares the plan with Time. | Next button |
| Step 2 of 4 | any | `[data-help="labor-window"]` | `src/components/labor-desk.tsx` | Prev, Today and Next move the window. Pick 2 to 12 weeks, or 3, 6, 9, or 12 months. Day or Week changes the columns on a week view. | Next button |
| Step 3 of 4 | any | `[data-testid="labor-board"]` | `src/components/labor-desk.tsx` | Each row is a person. A bar is a job. An empty stretch is time with no assignment. Red means that stretch is over 100%. | Next button |
| Step 4 of 4 | any | `[data-help="labor-add"]` | `src/components/labor-desk.tsx` | Add opens a panel. Pick the person, the job, the dates and the percent, then Add. Save keeps an edit. Delete removes it. | optional: skipped when the target is not on screen |

Done message: That's the board. It opens on 4 weeks. Utilization opens on 12 weeks until you pick a range.

#### Novice

- Filter by trade or job. A red stretch stays red even when a bar is filtered off.
- Bench is anyone under half assigned for the range you picked, from 2 weeks to 12 months.

#### Expert

Power tips:

- 2 to 12 weeks keep Day or Week columns. 3 months shows weeks. 6, 9, and 12 months show one column a month.
- Weekdays and hours per day are a shop setting. Owners and admins save them on Utilization.
- Planned hours skip weekends unless the shop counts those days. Clocked hours still count. Planned vs actual keeps its own dates.

What's new (shown while the content version is at or below the item's version):

- v2: 3, 6, 9, and 12 months sit beside 2 to 12 weeks. The board still opens on 4 weeks. Utilization still opens on 12 weeks.

## Module: Apps (`apps`)

### Screen: Apps (`apps`)

- Address: `/apps`
- Content version: 2
- Purpose line: Your own office suite in the browser: spreadsheets, documents, slides and PDFs. Windows, Software, Company Map and Local AI are in the Applications flyout.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

No walkthrough. The menu shows no Show me how button.

Done message: Nice work!

#### Novice

- Finished file that belongs to a job? Use File → Save copy as… in the editor and pick that job's folder.

#### Expert

Power tips:

- Local AI, when it shows, is a private assistant on the shop's own server.

### Screen: Spreadsheet (`apps-spreadsheet`)

- Address: `/apps/spreadsheet`
- Content version: 4
- Purpose line: Make and edit spreadsheets right in the browser. They save to your files.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 5 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 5 | any | `[data-help="office-tabs"]` | `src/components/office-desk.tsx` | A blank file is open. Start typing and it saves to My files. A blank you never type in is not kept. | Next button |
| Step 2 of 5 | any | `[data-help="office-open"]` | `src/components/office-desk.tsx` | Open… shows My files, Jobs and Recent. A job file you open saves back to the job. | optional: skipped when the target is not on screen |
| Step 3 of 5 | any | `[data-help="office-tabs"]` | `src/components/office-desk.tsx` | Save copy as… and Rename… are in the editor's File menu. Save copy as… names the file and puts it in My files or a job folder. | optional: skipped when the target is not on screen |
| Step 4 of 5 | any | `[data-help="office-another"]` | `src/components/office-desk.tsx` | New spreadsheet opens another blank file in a new tab. | Next button |
| Step 5 of 5 | any | `[data-help="office-tabs"]` | `src/components/office-desk.tsx` | Close a tab with × and the file saves. Click ? up here any time for help. | kettle celebrates |

Done message: Nice work!

#### Novice

- File → Download inside the editor keeps a copy on this computer.
- A blank you never type in is not kept. Anything you type in autosaves to My files.

#### Expert

Power tips:

- Open a file that's already open and CROK jumps to its tab.

### Screen: Document (`apps-document`)

- Address: `/apps/document`
- Content version: 4
- Purpose line: Make and edit documents right in the browser. They save to your files.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 5 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 5 | any | `[data-help="office-tabs"]` | `src/components/office-desk.tsx` | A blank file is open. Start typing and it saves to My files. A blank you never type in is not kept. | Next button |
| Step 2 of 5 | any | `[data-help="office-open"]` | `src/components/office-desk.tsx` | Open… shows My files, Jobs and Recent. A job file you open saves back to the job. | optional: skipped when the target is not on screen |
| Step 3 of 5 | any | `[data-help="office-tabs"]` | `src/components/office-desk.tsx` | Save copy as… and Rename… are in the editor's File menu. Save copy as… names the file and puts it in My files or a job folder. | optional: skipped when the target is not on screen |
| Step 4 of 5 | any | `[data-help="office-another"]` | `src/components/office-desk.tsx` | New document opens another blank file in a new tab. | Next button |
| Step 5 of 5 | any | `[data-help="office-tabs"]` | `src/components/office-desk.tsx` | Close a tab with × and the file saves. Click ? up here any time for help. | kettle celebrates |

Done message: Nice work!

#### Novice

- File → Download inside the editor keeps a copy on this computer.
- A blank you never type in is not kept. Anything you type in autosaves to My files.

#### Expert

Power tips:

- Open a file that's already open and CROK jumps to its tab.

### Screen: Presentation (`apps-slides`)

- Address: `/apps/slides`
- Content version: 4
- Purpose line: Make and edit slide shows right in the browser. They save to your files.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 5 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 5 | any | `[data-help="office-tabs"]` | `src/components/office-desk.tsx` | A blank file is open. Start typing and it saves to My files. A blank you never type in is not kept. | Next button |
| Step 2 of 5 | any | `[data-help="office-open"]` | `src/components/office-desk.tsx` | Open… shows My files, Jobs and Recent. A job file you open saves back to the job. | optional: skipped when the target is not on screen |
| Step 3 of 5 | any | `[data-help="office-tabs"]` | `src/components/office-desk.tsx` | Save copy as… and Rename… are in the editor's File menu. Save copy as… names the file and puts it in My files or a job folder. | optional: skipped when the target is not on screen |
| Step 4 of 5 | any | `[data-help="office-another"]` | `src/components/office-desk.tsx` | New presentation opens another blank file in a new tab. | Next button |
| Step 5 of 5 | any | `[data-help="office-tabs"]` | `src/components/office-desk.tsx` | Close a tab with × and the file saves. Click ? up here any time for help. | kettle celebrates |

Done message: Nice work!

#### Novice

- File → Download inside the editor keeps a copy on this computer.
- A blank you never type in is not kept. Anything you type in autosaves to My files.

#### Expert

Power tips:

- Open a file that's already open and CROK jumps to its tab.

### Screen: PDF (`apps-pdf`)

- Address: `/apps/pdf`
- Content version: 4
- Purpose line: Make and edit PDFs right in the browser. They save to your files.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 4 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 4 | any | `[data-help="office-open"]` | `src/components/office-desk.tsx` | A PDF has no blank file, so Open… is where you start. It lists My files, Jobs and Recent. Pick a PDF. A job file you open saves back to the job. | optional: skipped when the target is not on screen |
| Step 2 of 4 | any | `[data-help="office-tabs"]` | `src/components/office-desk.tsx` | Save copy as… and Rename… are in the editor's File menu. Save copy as… names the file and puts it in My files or a job folder. | optional: skipped when the target is not on screen |
| Step 3 of 4 | any | `[data-help="office-another"]` | `src/components/office-desk.tsx` | Open… here opens another PDF in a new tab. | Next button |
| Step 4 of 4 | any | `[data-help="office-tabs"]` | `src/components/office-desk.tsx` | Close a tab with × and the file saves. Click ? up here any time for help. | kettle celebrates |

Done message: Nice work!

#### Novice

- File → Download inside the editor keeps a copy on this computer.
- PDF has no blank file. Open… picks the PDF to work on.

#### Expert

Power tips:

- Open a file that's already open and CROK jumps to its tab.

### Screen: Windows (`apps-windows`)

- Address: `/apps/windows`
- Content version: 3
- Purpose line: A remote Windows desktop for programs that only run on Windows.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 2 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 2 | any | `[data-help="win-open"]` | `src/components/windows-desk.tsx`, `src/components/windows-view.tsx` | Open Windows. It stays in CROK and is already signed in. | Next button |
| Step 2 of 2 | any | `[data-help="win-open"]` | `src/components/windows-desk.tsx`, `src/components/windows-view.tsx` | If the desktop drops, CROK reconnects. Try again if the machine is not answering. | Next button |

Done message: Nice work!

#### Novice

- Allow pop-ups for CROK if a separate window does not open.

#### Expert

Power tips:

- Windows shows in the menu only for people with Windows access.

What's new (shown while the content version is at or below the item's version):

- v3: CROK keeps the Windows desktop and reconnects when the session drops.

### Screen: Local AI (`apps-local-ai`)

- Address: `/apps/local-ai`
- Content version: 6
- Purpose line: A private chat, image library, and studio on the shop server. Your chat list is yours alone.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 4 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 4 | any | `[data-help="ai-threads"]` | `src/components/local-ai-desk.tsx` | Your chats are listed here. On a phone they sit in a row above the conversation. | Next button |
| Step 2 of 4 | any | `[data-help="ai-composer"]` | `src/components/local-ai-desk.tsx` | Ask about an indexed document and click Send. The source file and page show under the answer. | Next button |
| Step 3 of 4 | any | `[data-help="ai-images"]` | `src/components/local-ai-desk.tsx` | Open Images to draw a picture. It waits in line if chat is using the GPU. | Next button |
| Step 4 of 4 | any | `[data-help="ai-studio"]` | `src/components/local-ai-desk.tsx`, `src/components/local-ai-studio.tsx` | Studio makes a picture or a short video on the shop GPU. The file stays in My Files, in AI Studio. | Next button |

Done message: Nice work!

#### Novice

- Delete removes the chat from your list. The shop keeps an audit log of questions asked, and an owner can export it. The answers stay with your chat.
- Download keeps a picture, or Save to job puts it on that job's files.
- Cancel stops your own studio job. An owner or admin can cancel someone else's.
- On Models, rename a saved model from its menu. One enabled local model can be marked Default.

#### Expert

Power tips:

- Owners index folders on Documents. CUI and ITAR stay off until controlled indexing is on.
- Only the software owner can turn Grok on under Models. CUI and ITAR stay on the local model.
- A chat waits out the current studio render, then goes ahead of the next one.

What's new (shown while the content version is at or below the item's version):

- v6: Studio makes a picture or a short video on the shop GPU and keeps it in My Files.

### Screen: Quick document (`apps-doc`)

- Address: `/apps/doc`
- Content version: 1
- Purpose line: A quick page for notes and letters. The draft stays on this browser.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 3 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 3 | any | `[data-help="doc-title"]` | `src/components/shop-doc.tsx` | Give the page a title. | Next button |
| Step 2 of 3 | any | `[data-help="doc-page"]` | `src/components/shop-doc.tsx` | Click the page and type. The buttons above make text bold, add lists or a table. | Next button |
| Step 3 of 3 | any | `[data-help="doc-save"]` | `src/components/shop-doc.tsx` | Click Save Word when you need a file to send or keep. | kettle celebrates |

Done message: Nice work!

#### Novice

- The draft lives on this browser only. Save Word to keep a real copy.

#### Expert

Power tips:

- Open loads an HTML, text or Word file into the page.

## Module: Report (`report`)

### Screen: Reports (`reports`)

- Address: `/reports`
- Content version: 1
- Purpose line: Build your own reports from CROK data and export them.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 6 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 6 | any | `[data-help="rep-list"]` | `src/routes/reports.tsx` | Pick a ready-made report, or click New report. | Next button |
| Step 2 of 6 | any | `[data-help="rep-columns"]` | `src/routes/reports.tsx` | Choose the data, then drag columns into the report, or double-click them. | Next button |
| Step 3 of 6 | any | `[data-help="rep-filters"]` | `src/routes/reports.tsx` | Use + Filter to narrow it down. | optional: skipped when the target is not on screen |
| Step 4 of 6 | any | `[data-help="rep-run"]` | `src/routes/reports.tsx` | Click Run to see the rows. | optional: skipped when the target is not on screen |
| Step 5 of 6 | any | `[data-help="rep-save"]` | `src/routes/reports.tsx` | Click Save to keep it in My reports. | optional: skipped when the target is not on screen |
| Step 6 of 6 | any | `[data-help="rep-export"]` | `src/routes/reports.tsx` | CSV or Excel downloads it. | optional: skipped when the target is not on screen; kettle celebrates |

Done message: Nice work!

#### Novice

- Built-in reports can't be changed, but Save as… makes your own copy.
- Group rows first, then add totals.

#### Expert

Power tips:

- Share with shop puts a report in Shop reports for everyone.
- Max rows keeps big tables fast.

## Module: Software (`software`)

### Screen: Software (`software`)

- Address: `/apps/software`
- Content version: 1
- Purpose line: Shop copies of Windows and Linux applications. License keys are not stored here.

#### Noob

First-visit greeting (once per content version): This is the shop software library. Windows and Linux each have a list.

The walkthrough has 3 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 3 | any | `[data-help="software-tabs"]` | `src/components/software-desk.tsx` | Windows and Linux list what you can download. Manage is for an owner or admin. | Next button |
| Step 2 of 3 | any | `[data-help="software-search"]` | `src/components/software-desk.tsx` | Search and the category list narrow the shelf. | Next button |
| Step 3 of 3 | any | `[data-help="software-list"]` | `src/components/software-desk.tsx` | Copy sha256 after a download to check the file. | Next button |

Done message: Nice work!

#### Novice

- No file yet means the entry is only a catalog row. An owner uploads the package.
- Add licensed tools such as Studio 5000 on Manage. Do not paste a license key.

#### Expert

Power tips:

- Fetch accepts only an official host baked into CROK. Any other address is refused.
- A file over 2 GB is refused. Upload the extracted package files instead.

## Module: Company Map (`company-map`)

### Screen: Company Map (`company-map`)

- Address: `/apps/company-map`
- Content version: 2
- Purpose line: A private globe of the company's offices, open worksites, prospects, and places people recommend.

#### Noob

First-visit greeting (once per content version): This is the company map. Turn layers on and off at the top. The list beside the map follows the same layers.

The walkthrough has 4 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 4 | any | `[data-help="company-map-layers"]` | `src/components/company-map-desk.tsx` | Each layer has its own shape: square offices, triangle worksites, diamond prospects, round favorites. | Next button |
| Step 2 of 4 | any | `[data-help="company-map-zoom"]` | `src/components/company-map-desk.tsx` | Zoom sets how close a fly-to lands: Region, City, Neighborhood, or Street. | Next button |
| Step 3 of 4 | any | `[data-help="company-map-list"]` | `src/components/company-map-desk.tsx` | Click a row to fly to it. The arrow on a row opens directions in this device's maps app. | Next button |
| Step 4 of 4 | any | `[data-help="company-map-globe"]` | `src/components/company-map-desk.tsx` | If your role allows it, right-click the map to add a favorite. Rate it with one to five stars, and comment with a thumbs up or down. | Next button |

Done message: Nice work!

#### Novice

- The Viewer role can read comments but cannot add a favorite, rate or comment.
- Near me asks for your location once to sort the list. It is not saved or sent.
- Zoom on the toolbar is how close a row, a pin, or Near me flies in. It stays on this device for you.
- Select a pin and drag it to correct it, if your role can move that pin.

#### Expert

Power tips:

- Addresses are looked up only by the self-hosted geocoder this install names. Without one, place pins by hand.

What's new (shown while the content version is at or below the item's version):

- v2: The toolbar Zoom menu sets Region, City, Neighborhood, or Street for every fly-to.

## Module: CROK Vault (`engineering`)

### Screen: CROK Vault (`engineering`)

- Address: `/engineering`
- Content version: 3
- Purpose line: CROK Vault: any file, vault folders, and import. Check a file out, check it in, and move a revision forward.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 4 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 4 | any | `[data-help="drawing-register"]` | `src/components/engineering-desk.tsx` | Library is the first tab. Find, Job, Status and Checkout narrow the list. Add file puts a file of any type in the open folder. | Next button |
| Step 2 of 4 | any | `[data-help="vault-checkout"]` | `src/components/engineering-desk.tsx` | Checkout narrows the list to files that are checked out, or only the ones you have out. | Next button |
| Step 3 of 4 | any | `[data-testid="engineering-tab-compare"]` | `src/components/engineering-desk.tsx` | Compare is the next tab. Right-click a file for Set as A, Set as B or Compare with…, or pick both on that tab. | optional: skipped when the target is not on screen |
| Step 4 of 4 | any | `[data-help="vault-settings"]` | `src/components/engineering-desk.tsx` | Settings is for people who can change vault settings. Keep, Holds, Purge, Import, Structure and Title block are inside it. | optional: skipped when the target is not on screen |

Done message: Nice work!

#### Novice

- Approve and issue show for a CAD Manager, admin, or owner, and never on your own revision. A legal hold keeps a drawing out of purge.

#### Expert

Power tips:

- Force-unlock asks for the passkey. Purge shows the dry run first. Nothing is deleted until you confirm.

#### Pane: compare (`engineering:compare`)

- Chosen by `?pane=compare` or `?tab=compare` in the address.
- Content version: 1
- Purpose line: Compare two drawings, or two revisions of one. Nothing is merged or changed.

##### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 3 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 3 | any | `[data-testid="vault-compare-pick-a"]` | `src/components/vault-compare-tab.tsx` | Pick the older drawing as A. Find narrows the list. Revision picks which one; Newest is the default. | Next button |
| Step 2 of 3 | any | `[data-testid="vault-compare-pick-b"]` | `src/components/vault-compare-tab.tsx` | Pick the newer drawing as B the same way. | Next button |
| Step 3 of 3 | any | `[data-testid="vault-compare-open"]` | `src/components/file-browser.tsx`, `src/components/vault-compare-tab.tsx` | Click Compare. It opens side by side, with Overlay and Changes beside it. Swap A and B flips them. | Next button |

Done message: Nice work!

##### Novice

- You can also right-click a file in Library and choose Set as A or Set as B.

##### Expert

Power tips:

- Compare with… on a file in Library opens this tab with that file already set as A.

#### Pane: settings (`engineering:settings`)

- Chosen by `?pane=settings` or `?tab=settings` in the address.
- Content version: 1
- Purpose line: Vault settings for people who can change them: how long revisions are kept, holds, purge, import, structure and the title block.

##### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 6 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 6 | any | `[data-testid="engineering-tab-keep"]` | `src/components/engineering-desk.tsx` | Keep sets the check-out expiry, the max file size, the Retention rule and which file types are blocked. Save stays with the fields. | optional: skipped when the target is not on screen |
| Step 2 of 6 | any | `[data-testid="engineering-tab-holds"]` | `src/components/engineering-desk.tsx` | Holds keeps a drawing out of purge until the hold is lifted. | optional: skipped when the target is not on screen |
| Step 3 of 6 | any | `[data-testid="engineering-tab-purge"]` | `src/components/engineering-desk.tsx` | Purge shows a dry run first. Nothing is deleted until you confirm. | optional: skipped when the target is not on screen |
| Step 4 of 6 | any | `[data-testid="engineering-tab-import"]` | `src/components/engineering-desk.tsx` | Import brings in files from a source you pick, with a CSV to map. A blank column can come from the title block; the CSV wins when both are filled. | optional: skipped when the target is not on screen |
| Step 5 of 6 | any | `[data-testid="engineering-tab-structure"]` | `src/components/engineering-desk.tsx` | Structure sets templates, the number pattern, properties, and who may move a state. Folders are managed in Library. | optional: skipped when the target is not on screen |
| Step 6 of 6 | any | `[data-testid="engineering-tab-title"]` | `src/components/engineering-desk.tsx` | Title block: the tag map fills blank columns. Reading title blocks during import can be turned off. | optional: skipped when the target is not on screen |

Done message: Nice work!

##### Novice

- Which of these tabs show depends on your Engineering level. A tab you cannot use is not listed.

##### Expert

Power tips:

- Force-unlock and Purge ask for the passkey. Purge shows the dry run first.

## Module: Manufacture (`manufacture`)

### Screen: Manufacture (`manufacture`)

- Address: `/manufacture`
- Content version: 1
- Purpose line: Work orders, routing, UL programs, and the traveler. UL and General stay in separate folders.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 7 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 7 | any | `[data-help="manufacture-tabs"]` | `src/components/work-order-desk.tsx` | Floor is the work orders. Routing holds templates. UL holds programs, SCCR, and labels. Quality holds checklists and nonconformance. | Next button |
| Step 2 of 7 | any | `[data-help="manufacture-quality"]` | `src/components/work-order-desk.tsx` | Open Quality for a QC template or an NCR. Open a work order, then QC, to record pass, fail, or N/A. | Next button |
| Step 3 of 7 | any | `[data-help="manufacture-routing"]` | `src/components/work-order-desk.tsx` | Open Routing to add a template or copy it onto a work order. Print traveler lists the steps, the kit, and the sign-off boxes. | Next button |
| Step 4 of 7 | any | `[data-help="manufacture-ul"]` | `src/components/work-order-desk.tsx` | Open UL for programs, component approvals, the SCCR worksheet, and label serials. | Next button |
| Step 5 of 7 | any | `[data-help="manufacture-tree"]` | `src/components/work-order-desk.tsx` | Right-click a folder. The menu shows only what your level allows. | Next button |
| Step 6 of 7 | any | `[data-help="mfg-events-tab"]` | `src/components/work-order-desk.tsx` | Events lists what the floor sent. The mark and the word say the status. Right-click a handoff to accept it when your level allows. | Next button |
| Step 7 of 7 | any | `[data-help="manufacture-bom"]` | `src/components/work-order-bom.tsx`, `src/components/work-order-desk.tsx` | In an open work order, BOM is the part list. Shortage, next to it, requests parts, and Purchasing off keeps the list and CSV. Pick pulls a line. | optional: skipped when the target is not on screen; shown when: a work order is open in the focus view |

Done message: Nice work!

#### Novice

- A closed module answers Not found. Opening it is a company module switch.
- A purchase request groups shortages by vendor. A second submit reuses the open one.

#### Expert

Power tips:

- A work order step on time is optional. Week totals and overtime stay on the hours.

## Module: Receiving (`receiving`)

### Screen: Receiving (`receiving`)

- Address: `/receiving`
- Content version: 1
- Purpose line: Receipts, inspection, bins, and the stock ledger.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 4 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 4 | any | `[data-help="receiving-tabs"]` | `src/components/receiving-desk.tsx` | Incoming holds receipts. Inventory is locations and bins. Ledger lists movements. | Next button |
| Step 2 of 4 | any | `[data-help="receiving-tree"]` | `src/components/receiving-desk.tsx` | Right-click a folder. New receipt is edit. Inspect and Put away are admin. | Next button |
| Step 3 of 4 | any | `[data-help="receiving-tab-inventory"]` | `src/components/receiving-desk.tsx` | Inventory: on-hand sits under the bin. Adjust waits on Approvals. The word sits with the mark. | Next button |
| Step 4 of 4 | any | `[data-help="receiving-tab-ledger"]` | `src/components/receiving-desk.tsx` | Ledger: each row is a movement. Import and Delete ledger rows ask for the passkey. | Next button |

Done message: Nice work!

#### Novice

- A hold opens a nonconformance and stays out of on-hand.

#### Expert

Power tips:

- A purchase-order receipt uses the material id and posts the purchasing line.

## Module: Shipping (`shipping`)

### Screen: Shipping (`shipping`)

- Address: `/shipping`
- Content version: 2
- Purpose line: Pack and ship from a work order, a job, or ad hoc. The job is told when the goods leave.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 2 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 2 | any | `[data-help="shipping-tree"]` | `src/components/shipping-desk.tsx` | Outgoing holds Draft, Packed, Shipped, Delivered, and Cancelled. Right-click shows only your level. | Next button |
| Step 2 of 2 | any | `[data-help="shipping-tree"]` | `src/components/shipping-desk.tsx` | Open a shipment for packages, tracking, the packing list, and the bill of lading. | Next button |

Done message: Nice work!

#### Novice

- Ship, Mark delivered, and Void label stay off the menu until the level is admin. Proof is added after it ships.

#### Expert

Power tips:

- Receiving off keeps lines as descriptions and skips the stock ledger. A short bin is refused. Ship anyway is the admin override and asks for the passkey.

## Module: CROKPIT (`crok`)

### Screen: CROK (`crok`)

- Address: `/desk`
- Content version: 1
- Purpose line: Who works here and what they can open. Owners only.

#### Noob

First-visit greeting (once per content version): Hi, I'm crok! This is where people get added to CROK. Want me to show you how?

The walkthrough has 3 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 3 | any | `[data-help="people-add"]` | `src/components/shop-access.tsx` | Type the person's name and work email (that's how they sign in), pick a role, then click Add employee. | Next button |
| Step 2 of 3 | any | `[data-help="people-list"]` | `src/components/shop-access.tsx` | Click a person. Find searches name or email. Inactive locks them out without deleting anything. | optional: skipped when the target is not on screen |
| Step 3 of 3 | any | `[data-testid="nav-pages"]` | `src/components/nav-rail.tsx` | Open the nine dots and choose CROKPIT. People has the roster and each person's record. | optional: skipped when the target is not on screen |

Done message: That's it. New people can sign in right away.

#### Novice

- Import Outlook contacts from a CSV or vCard, or paste a name and email list. Personal addresses are not stored.
- Open a person to edit. The name saves when you leave it. Invite is on Sign-in.
- A person's role sets their modules. Change the role, then Apply it on the Roles page.
- Org chart sits on this row. Viewer and above can open it. The other tabs stay with the owner.

#### Expert

Power tips:

- Move My Files to owner keeps a leaver's files. It's written to the Log.

#### Pane: people (`crok:people`)

- Chosen by `?pane=people` or `?tab=people` in the address.
- Content version: 1
- Purpose line: Who works here and what they can open. Owners only.

##### Noob

First-visit greeting (once per content version): Hi, I'm crok! This is where people get added to CROK. Want me to show you how?

The walkthrough has 3 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 3 | any | `[data-help="people-add"]` | `src/components/shop-access.tsx` | Type the person's name and work email (that's how they sign in), pick a role, then click Add employee. | Next button |
| Step 2 of 3 | any | `[data-help="people-list"]` | `src/components/shop-access.tsx` | Click a person. Find searches name or email. Inactive locks them out without deleting anything. | optional: skipped when the target is not on screen |
| Step 3 of 3 | any | `[data-testid="nav-pages"]` | `src/components/nav-rail.tsx` | Open the nine dots and choose CROKPIT. People has the roster and each person's record. | optional: skipped when the target is not on screen |

Done message: That's it. New people can sign in right away.

##### Novice

- Import Outlook contacts from a CSV or vCard, or paste a name and email list. Personal addresses are not stored.
- Open a person to edit. The name saves when you leave it. Invite is on Sign-in.
- A person's role sets their modules. Change the role, then Apply it on the Roles page.
- Org chart sits on this row. Viewer and above can open it. The other tabs stay with the owner.

##### Expert

Power tips:

- Move My Files to owner keeps a leaver's files. It's written to the Log.

#### Pane: modules (`crok:modules`)

- Chosen by `?pane=modules` or `?tab=modules` in the address.
- Content version: 1
- Purpose line: Every part of CROK and where it stands: Live, Beta, In progress, Planned or Hidden.

##### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 3 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 3 | any | `[data-help="modules-list"]` | `src/components/cockpit-modules.tsx` | Each row is a module or feature, with its status, where it lives and what it does. | Next button |
| Step 2 of 3 | any | `[data-help="modules-list"]` | `src/components/cockpit-modules.tsx` | Change a status to override it for the company. Planned, In progress and Hidden stay off the rail. | optional: skipped when the target is not on screen |
| Step 3 of 3 | any | `[data-help="modules-hosting"]` | `src/components/cockpit-modules.tsx` | Hosting notes live at the bottom. No container is started from here. | optional: skipped when the target is not on screen; kettle celebrates |

Done message: Nice work!

##### Novice

- Live and Beta open only for people whose role grants the tab. Set that in Roles.
- Badges sits beside Volumes. IT Admin sets bronze, silver, and gold.

##### Expert

Power tips:

- Me, CROKPIT and Sandbox are always on and can't be overridden.

#### Pane: org (`crok:org`)

- Chosen by `?pane=org` or `?tab=org` in the address.
- Content version: 1
- Purpose line: Managers each have their own card. Other people share a group card by role under that manager.

##### Noob

First-visit greeting (once per content version): This is the org chart. Want a quick look?

The walkthrough has 4 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 4 | any | `[data-help="org-search"]` | `src/components/org-chart.tsx` | Type a name in Find. That person is marked Match on every role they hold. | Next button |
| Step 2 of 4 | any | `[data-help="org-fit"]` | `src/components/org-chart.tsx` | Fit puts the whole chart on screen. Drag the chart to move it. Zoom in and Zoom out sit beside Fit. | Next button |
| Step 3 of 4 | any | `[data-help="org-chart"]` | `src/components/org-chart.tsx` | A Manager card is one person. A Group card lists the others side by side. Collapse hides the cards under that box. | Next button |
| Step 4 of 4 | any | `[data-help="org-export"]` | `src/components/org-chart.tsx` | Print opens a paper copy you can save as PDF. PNG downloads a picture. | Next button |

Done message: Nice work!

##### Novice

- Owner or Admin can drag a person onto a manager or a group. That saves who they report to.

##### Expert

Power tips:

- A percent or a rank does not change the width. People on the same level stay side by side.

#### Pane: roles (`crok:roles`)

- Chosen by `?pane=roles` or `?tab=roles` in the address.
- Content version: 1
- Purpose line: Roles set which tabs a person sees and which prices are hidden.

##### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 3 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 3 | any | `[data-help="roles-new"]` | `src/components/shop-roles.tsx` | Pick a role on the left, or type a name under New role to make one. | optional: skipped when the target is not on screen |
| Step 2 of 3 | any | `[data-help="roles-tabs"]` | `src/components/shop-roles.tsx` | Turn each tab on or off for this role. | optional: skipped when the target is not on screen |
| Step 3 of 3 | any | `[data-help="roles-save"]` | `src/components/shop-roles.tsx` | Click Save defaults, then Apply to update everyone already on the role. | optional: skipped when the target is not on screen; kettle celebrates |

Done message: Nice work!

##### Novice

- Obscure hides prices (cost, vendor, profit) on a screen without hiding the screen.

##### Expert

Power tips:

- Saving a role doesn't change people until you click Apply.

#### Pane: settings (`crok:settings`)

- Chosen by `?pane=settings` or `?tab=settings` in the address.
- Content version: 1
- Purpose line: Your company's record. CROK and Storage are always on.

##### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

No walkthrough. The menu shows no Show me how button.

Done message: Nice work!

##### Novice

No tips.

##### Expert

No tips or shortcuts.

#### Pane: log (`crok:log`)

- Chosen by `?pane=log` or `?tab=log` in the address.
- Content version: 1
- Purpose line: Everything people changed, in plain sentences, newest first.

##### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

No walkthrough. The menu shows no Show me how button.

Done message: Nice work!

##### Novice

- Estimates, files, time and settings changes all show here.

##### Expert

No tips or shortcuts.

#### Pane: employees (`crok:employees`)

- Chosen by `?pane=employees` or `?tab=employees` in the address.
- Content version: 1
- Purpose line: Record: each person's employee record, on the People screen.

##### Noob

Pending: only the purpose line shows. No greeting, steps or tips.

##### Novice

No tips.

##### Expert

No tips or shortcuts.

#### Pane: pid (`crok:pid`)

- Chosen by `?pane=pid` or `?tab=pid` in the address.
- Content version: 1
- Purpose line: PID: company output against its target, what the controller says to do, and the knobs to tune it.

##### Noob

Pending: only the purpose line shows. No greeting, steps or tips.

##### Novice

No tips.

##### Expert

No tips or shortcuts.

#### Pane: lock (`crok:lock`)

- Chosen by `?pane=lock` or `?tab=lock` in the address.
- Content version: 1
- Purpose line: Lock: MFA list and Remove people. Same tools live under Diagnostics → Authenticated Users.

##### Noob

Pending: only the purpose line shows. No greeting, steps or tips.

##### Novice

No tips.

##### Expert

No tips or shortcuts.

## Module: Account (`account`)

### Screen: Account (`account`)

- Address: `/account`
- Content version: 1
- Purpose line: The shop's books: job costs, overhead, bills, invoices, reports and settings.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 1 step when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 1 | any | `[data-help="account-books"]` | `src/components/account-books.tsx` | Pick a tab up top: Job costs, AP, AR, Reports, Import and the rest. | Next button |

Done message: Nice work!

#### Novice

- Receipts accepted in Expense post here on their own.

#### Expert

No tips or shortcuts.

#### Pane: import (`account:import`)

- Chosen by `?pane=import` or `?tab=import` in the address.
- Content version: 1
- Purpose line: Bring in your old books: accounts, vendors, customers, open bills and invoices, and opening balances.

##### Noob

First-visit greeting (once per content version): Hi, I'm crok! Moving your books in? I'll walk you through it.

The walkthrough has 4 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 4 | any | `[data-help="account-import-file"]` | `src/components/account-books-import.tsx` | Pick what you're importing and where it came from, choose the file, then click Upload. | Next button |
| Step 2 of 4 | any | `[data-help="account-import-map"]` | `src/components/account-books-import.tsx` | Match each CROK field to a column. Click Check again after a change. Save mapping to reuse it. | optional: skipped when the target is not on screen; shown when: after a file is uploaded |
| Step 3 of 4 | any | `[data-help="account-import-preview"]` | `src/components/account-books-import.tsx` | Red rows have a problem. Grey rows are already in CROK and get skipped. | optional: skipped when the target is not on screen; shown when: after a file is uploaded |
| Step 4 of 4 | any | `[data-help="account-import-commit"]` | `src/components/account-books-import.tsx` | If rows have errors, tick Leave out the rows with errors. Confirm your sign-in, then click Import N rows (Post opening balances for a trial balance). | optional: skipped when the target is not on screen; kettle celebrates; shown when: after a file is uploaded |

Done message: Do accounts first, then vendors and customers, open bills and invoices, and the trial balance last.

##### Novice

- QuickBooks, Xero, Sage, FreshBooks and Wave exports are matched by their column names.
- The opening trial balance shows a dry run first. Anything off goes to Opening balance equity.
- Nothing is saved until you click Import N rows. Discard throws the upload away.

##### Expert

Power tips:

- Saved mappings go by column name, so next month's export still lines up.

### Screen: Import (`import`)

- Address: `/import`
- Content version: 1
- Purpose line: Bring CRM, jobs, time, the roster and parts in from a file. Owner and Admin only.

#### Noob

First-visit greeting (once per content version): Hi, I'm crok! One step at a time, and nothing is saved until you click Import.

The walkthrough has 6 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Import, part 1 of 5: Choose (Step 1 of 6) | any | `[data-help="import-wizard"]` | `src/components/shared-import-desk.tsx` | Pick what is in the file and which system it came from, then click Next. | Next button |
| Import, part 2 of 5: File (Step 2 of 6) | any | `[data-help="import-wizard"]` | `src/components/shared-import-desk.tsx` | Choose the file. For lines, enter the estimate number. Then click Upload. | Next button |
| Import, part 3 of 5: Map (Step 3 of 6) | any | `[data-help="import-wizard"]` | `src/components/shared-import-desk.tsx` | Match each field to a column and click Save. Preview stays off until you save. | Next button |
| Import, part 4 of 5: Preview (Step 4 of 6) | any | `[data-help="import-wizard"]` | `src/components/shared-import-desk.tsx` | Read the rows. Confirm with your sign-in method, then click Import when nothing is in error. Nothing is saved before that. | Next button |
| Import, part 5 of 5: Done (Step 5 of 6) | any | `[data-help="import-wizard"]` | `src/components/shared-import-desk.tsx` | Undo this import puts that batch back, when the rows can be removed. | kettle celebrates |
| Step 6 of 6 | any | `[data-help="import-live-link"]` | `src/components/shared-import-desk.tsx` | Live connections opens the connections page. They stay off until credentials are saved. Pull brings rows in to preview. Secrets stay on the server. | optional: skipped when the target is not on screen; shown when: Live connections is offered on the Choose part |

Done message: Nice work!

#### Novice

- A file from Xero is stamped so Local AI leaves those rows out.
- A live connection stays off until an Owner or Admin saves credentials.

#### Expert

Power tips:

- One bad row stops the whole batch. Nothing is half-saved.

## Module: Surveys (`surveys`)

### Screen: Surveys (`surveys`)

- Address: `/surveys`
- Content version: 1
- Purpose line: Ask the shop a few questions, pick who answers, and read the results.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 2 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 2 | any | `[data-help="survey-tabs"]` | `src/components/surveys-desk.tsx` | Surveys lists what is open for you. New writes one. Results counts the answers. | Next button |
| Step 2 of 2 | any | `[data-help="survey-tabs"]` | `src/components/surveys-desk.tsx` | Anonymous hides names. Named shows who said what. | Next button |

Done message: Nice work!

#### Novice

- Choice, multi-choice, rating, and text. Open and close are on your clock.

#### Expert

Power tips:

- A role or department is whoever has it when they open the survey.

## Module: Banners (`banners`)

### Screen: Banners (`banners`)

- Address: `/banners`
- Content version: 1
- Purpose line: Post a notice across the top of CROK for a stretch of time.

#### Noob

First-visit greeting: none written, so the bubble shows the purpose line.

The walkthrough has 2 steps when every target is on screen.

| Step label | Device | Target | Lives in | Expected result | Behavior |
| --- | --- | --- | --- | --- | --- |
| Step 1 of 2 | any | `[data-help="banner-tabs"]` | `src/components/banners-desk.tsx` | Scheduled lists notices. New writes one when you can edit. | Next button |
| Step 2 of 2 | any | `[data-help="banner-bar"]` | `src/components/notice-flip.tsx` | Dismiss hides it until you close the browser. Mute a person or a type under Settings. | optional: skipped when the target is not on screen |

Done message: Nice work!

#### Novice

- Critical is red. A timesheet rule drops off once that week has time entered.

#### Expert

Power tips:

- Mute lives on your settings, so a notice from one person can stay quiet.
