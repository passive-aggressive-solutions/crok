/**
 * Per-screen help for crok, the CROK helper, keyed by SCREENS[].id.
 * Noob: a greeting plus a step-by-step walkthrough. Novice: short tips. Expert: power tips.
 * Targets are [data-help="..."] anchors in the components (or existing data-testids).
 * Rules: plain words, name the visible button label, no screen numbers, no old product name.
 * Pure module (tests import it directly).
 */
import { sel, type HelpBody, type ScreenHelp } from "./screen-help-types.ts";

const h = sel.help;
const t = sel.test;

/** Purpose-only body for content still waiting for sign-off. */
function pending(purpose: string): HelpBody {
  return { version: 1, purpose, pending: true, noob: { steps: [] }, novice: { tips: [] }, expert: { tips: [] } };
}

function office(kind: string, things: string): ScreenHelp {
  const pdf = kind === "apps-pdf";
  const newButton = kind === "apps-spreadsheet" ? "New spreadsheet" : kind === "apps-document" ? "New document" : "New presentation";
  return {
    screen: kind,
    version: 4,
    purpose: `Make and edit ${things} right in the browser. They save to your files.`,
    noob: {
      steps: pdf
        ? [
            { target: h("office-open"), optional: true, text: "A PDF has no blank file, so Open… is where you start. It lists My files, Jobs and Recent. Pick a PDF. A job file you open saves back to the job." },
            { target: h("office-tabs"), optional: true, text: "Save copy as… and Rename… are in the editor's File menu. Save copy as… names the file and puts it in My files or a job folder." },
            { target: h("office-another"), text: "Open… here opens another PDF in a new tab." },
            { target: h("office-tabs"), kettle: "celebrate", text: "Close a tab with × and the file saves. Click ? up here any time for help." },
          ]
        : [
            { target: h("office-tabs"), text: "A blank file is open. Start typing and it saves to My files. A blank you never type in is not kept." },
            { target: h("office-open"), optional: true, text: "Open… shows My files, Jobs and Recent. A job file you open saves back to the job." },
            { target: h("office-tabs"), optional: true, text: "Save copy as… and Rename… are in the editor's File menu. Save copy as… names the file and puts it in My files or a job folder." },
            { target: h("office-another"), text: `${newButton} opens another blank file in a new tab.` },
            { target: h("office-tabs"), kettle: "celebrate", text: "Close a tab with × and the file saves. Click ? up here any time for help." },
          ],
    },
    novice: {
      tips: pdf
        ? [
            { text: "File → Download inside the editor keeps a copy on this computer." },
            { text: "PDF has no blank file. Open… picks the PDF to work on." },
          ]
        : [
            { text: "File → Download inside the editor keeps a copy on this computer." },
            { text: "A blank you never type in is not kept. Anything you type in autosaves to My files." },
          ],
    },
    expert: { tips: [{ text: "Open a file that's already open and CROK jumps to its tab." }] },
  };
}


const crokPeople: HelpBody = {
  version: 1,
  purpose: "Who works here and what they can open. Owners only.",
  greeting: "Hi, I'm crok! This is where people get added to CROK. Want me to show you how?",
  noob: {
    steps: [
      { target: h("people-add"), text: "Type the person's name and work email (that's how they sign in), pick a role, then click Add employee." },
      { target: h("people-list"), optional: true, text: "Click a person. Find searches name or email. Inactive locks them out without deleting anything." },
      { target: t("nav-pages"), optional: true, text: "Open the nine dots and choose CROKPIT. People has the roster and each person's record." },
    ],
    done: "That's it. New people can sign in right away.",
  },
  novice: {
    tips: [
      { text: "Import Outlook contacts from a CSV or vCard, or paste a name and email list. Personal addresses are not stored." },
      { text: "Open a person to edit. The name saves when you leave it. Invite is on Sign-in." },
      { text: "A person's role sets their modules. Change the role, then Apply it on the Roles page." },
      { text: "Org chart sits on this row. Viewer and above can open it. The other tabs stay with the owner." },
    ],
  },
  expert: { tips: [{ text: "Move My Files to owner keeps a leaver's files. It's written to the Log." }] },
};

export const SCREEN_HELP: Record<string, ScreenHelp> = {
  // ---------------- Home and ME ----------------
  "home-settings": {
    screen: "home-settings",
    version: 1,
    purpose: "Shop desk settings: mail, offices, the shop's time rules, and the desktop new people start on.",
    noob: {
      steps: [
        { target: h("homeset-time"), text: "Time is the shop's week, overtime and clock. Owner and Admin save it. Everyone else can view." },
        { target: h("homeset-desktop"), optional: true, text: "Desktop is the style new people start on. Classic stays until an owner changes it." },
        { target: h("homeset-back"), text: "Click Back to Me when you are done." },
      ],
    },
    novice: {
      tips: [
        { text: "Desktop applies to people who join after the change. People already on a desk keep their style." },
      ],
    },
    expert: { tips: [] },
  },
  me: {
    screen: "me",
    version: 1,
    purpose: "Your own homepage. Only you can see it.",
    greeting: "Welcome to CROK! I'm crok, your helper. This page is yours, and only you can see it. Want a 30-second look around?",
    noob: {
      steps: [
        { target: h("me-greeting"), text: "This is ME, your own corner. Nobody else in the shop sees your widgets, links or notes." },
        { target: t("me-grid"), text: "These cards are widgets: little tools you can keep or hide." },
        { target: t("widget-weather"), optional: true, text: "Set your weather: click the location, type a city or ZIP, or tap Use my location." },
        { target: t("widget-links"), optional: true, text: "Keep your favorite websites here. Type a Name and an address, then click Add." },
        { target: t("widget-feedback"), optional: true, text: "Found a bug or have an idea? Tell us here. You can see what everyone else asked for too." },
        { target: t("me-customize"), advanceOn: "click", text: "Click Customize to choose which widgets show and in what order." },
        { target: t("me-customize-panel"), waitFor: t("me-customize-panel"), text: "Check a box to show a widget. Drag a row or use the arrows to move it. It saves itself; click Done when you're happy." },
        { target: t("module-tabs"), kettle: "celebrate", text: "Ready to work? The icons on the left open Estimate, Job, Time and the rest. The nine dots open every module and its pages. Me brings you back here." },
        { target: h("page-split"), optional: true, text: "On a wide screen, Split asks which module opens next. Nothing opens until you pick. Esc cancels. Ctrl-click a menu link for the focused page." },
        { target: h("page-split"), optional: true, text: "Split sits on every page until no more fit. Beside this page puts the next one there. A new window uses the same sign-in." },
        { target: h("page-split"), optional: true, text: "A lock means the screen can hold more pages than this window. Widen the window, or zoom out with Ctrl+minus. Four pages is the maximum." },
      ],
      done: "You're all set. Come back to ME any time.",
    },
    novice: {
      tips: [
        { text: "Customize saves as you go. Watch for Saved next to the button." },
        { text: "Notes and Clock are off at first. Turn them on in Customize." },
        { text: "Reset layout puts the widgets back but keeps your notes and links." },
        { text: "The Settings widget opens your colors, catalogs and helper level." },
        { text: "Drag a divider to resize. Swap and close sit on every page. Split on a page opens the next one beside it." },
        { text: "Open in a new window, or Open on a screen when the browser can see it. Drag that window to a spare monitor." },
        { text: "A locked Split row needs a wider window. Zoom out with Ctrl+minus when the screen is full. Four pages is the maximum." },
      ],
    },
    expert: {
      tips: [
        { text: "Press G to open every module. Esc closes it. Pin or unpin a module from that grid." },
        { text: "Ctrl-click, Cmd-click, or middle-click a menu link to open it in the focused page." },
        { text: "Type to filter the Split list. Arrow keys move. Enter opens the module. Esc adds nothing." },
        { text: "Choose Open in a new window, or Open on a screen, then the module. That page keeps your sign-in." },
        { text: "Locked Split rows unlock when the window widens. Ctrl+minus is for when the screen itself is full." },
        { text: "Click Me at the bottom of the menu to get back here." },
        { text: "The Clock widget can show a second time zone: Customize, then Clock, then Settings." },
        { text: "Reorder from the keyboard: Tab to a row's ▲ / ▼ buttons." },
      ],
      shortcuts: [
        { keys: "Ctrl/Cmd-click", does: "Open that menu link in the focused page, or a new page when there is room." },
        { keys: "Ctrl+minus", does: "Zoom out so the screen can fit another Split page." },
      ],
      whatsNew: [{ version: 1, text: "The Feedback widget lets you +1 what others asked for." }],
    },
  },
  "user-options": {
    screen: "user-options",
    version: 2,
    purpose: "Your personal settings. They change CROK only for you.",
    // My settings is six tabs (?tab=). The base body is the Profile tab; every other tab has a pane, so a step
    // only points at what that tab shows.
    noob: {
      steps: [
        { target: t("settings-tabs"), text: "Profile, My Shift, Security, Workspace, Notifications and Integrations are tabs. Each one has its own settings and its own help." },
      ],
    },
    novice: {
      tips: [
        { text: "Profile shows who you are signed in as. Everything you can change is on the other tabs." },
        { text: "Everything here saves itself. Watch for Saved next to the heading." },
      ],
    },
    expert: { tips: [{ text: "Set the helper per module on Workspace, under Helper, then Set per module." }] },
    panes: {
      shift: {
        version: 1,
        purpose: "The hours the Time grid shows for you. The shop sets the clock and overtime.",
        noob: {
          steps: [
            { target: h("opt-time"), text: "Pick Day, Night or All for the Time grid. Drag the bar to set that shift. The shop's clock and overtime are on Shop desk settings." },
          ],
        },
        novice: { tips: [{ text: "This changes only what your Time grid shows. It does not change your hours or your overtime." }] },
        expert: { tips: [] },
      },
      security: {
        version: 1,
        purpose: "Where you have signed in, how you confirm it is you, and your password.",
        noob: {
          steps: [
            { target: t("account-security"), text: "Signed-in devices, your sign-in methods and Change password are here. Saving a new password signs your other devices out." },
          ],
        },
        novice: { tips: [{ text: "Type the new password twice. It has to match." }] },
        expert: { tips: [] },
      },
      workspace: {
        version: 1,
        purpose: "How CROK looks and behaves for you: palette, desktop style, Knapsack, catalogs and the helper.",
        noob: {
          steps: [
            { target: h("opt-appearance"), text: "Pick a palette and a desktop style. Graphite and Classic are the way back. Color-blind safe sits on any palette." },
            { target: h("opt-link-cubby"), text: "Knapsack keeps shortcuts to pages you already open. Right-click and choose Open Knapsack. Alt+C does the same." },
            { target: h("opt-catalogs"), text: "Choose the catalogs the Material and Assembly editors open with." },
            { target: h("opt-assistant"), kettle: "celebrate", text: "Here's where you tell me how much to help: Noob, Novice, Expert or Off. Everything here saves itself." },
          ],
        },
        novice: {
          tips: [
            { text: "A custom palette with hard-to-read text can't be saved. CROK tells you why." },
            { text: "Color-blind safe strengthens lines and uses status colors that stay apart when red, green, and brown blend. The swatches show that set." },
            { text: "Mint is a bottom panel and a menu. Switch back to Classic from that menu or from Desktop style." },
            { text: "Mint workspaces are the numbered boxes on the panel. Each box keeps that desk's pages." },
            { text: "Right-click a Menu row and choose Add to desktop. Icons show on the desktop. Right-click an icon to rename, remove, or drag it." },
            { text: "Catalogs here are only the starting point. Each editor can still change them." },
            { text: "Knapsack's right-click menu and sounds can be turned off here." },
          ],
        },
        expert: {
          tips: [{ text: "Set the helper per module under Helper, then Set per module." }],
          shortcuts: [
            { keys: "Alt+C", does: "Open or close Knapsack. Shift+right-click keeps the browser menu." },
            { keys: "Ctrl+Esc", does: "Open the Mint menu. Alt+` cycles pages. Ctrl+Alt+D shows the desktop. Super does the same as Ctrl+Esc when the browser allows it." },
            { keys: "Ctrl+Alt+Left", does: "Switch to the previous Mint workspace. Ctrl+Alt+Right switches to the next." },
          ],
        },
      },
      notifications: {
        version: 1,
        purpose: "Which manufacturing events notify you.",
        noob: {
          steps: [
            { target: h("mfg-notify-settings"), text: "Notifications picks manufacturing events. The bell stays on. Email is only an approval, a hold, or a late item." },
          ],
        },
        novice: { tips: [] },
        expert: { tips: [] },
      },
      integrations: {
        version: 1,
        purpose: "Chat on your own settings: how you show, how you ring, and browser notifications.",
        noob: {
          steps: [
            { target: h("opt-chat"), text: "Roster shows you active or away. Incoming rings this browser or shows a banner. Prefer picks video or voice." },
            { target: h("me-chat-notify"), text: "Browser notifications stay off until you turn them on and this browser allows them." },
          ],
        },
        novice: { tips: [{ text: "These are the same settings as Chat, then Settings." }] },
        expert: { tips: [] },
      },
    },
  },
  approvals: {
    screen: "approvals",
    version: 1,
    purpose: "Six kinds of requests wait here for your approval: Timesheets, Expenses, Shop, Purchases, Estimates and PTO.",
    noob: {
      steps: [
        { target: t("approvals-list"), text: "Pick a kind: Timesheets, Expenses, Shop, Purchases, Estimates or PTO. Each row is something submitted for your approval." },
        { target: t("approval-item"), optional: true, text: "Approve it, or reject it with a note so they can fix it." },
      ],
      done: "Approved timesheets and expenses go to accounting. Rejected ones go back to the person who sent them.",
    },
    novice: { tips: [{ text: "Tick several rows, then click the Approve button that shows the count, like Approve 3 selected, to clear them at once." }] },
    expert: { tips: [{ text: "Owner, Admin and Accounting can reopen an approved item; its ledger entry is reversed." }] },
  },
  purchasing: {
    screen: "purchasing",
    version: 1,
    purpose: "Fulfill purchase orders the Project Manager already approved.",
    noob: {
      steps: [
        { target: t("purchasing-list"), text: "Open shows orders waiting to be priced, ordered, or received. Closed is finished work." },
        { target: t("purchase-order"), optional: true, text: "Open an order to record vendor quotes, place the PO, receive it, and store the paperwork." },
      ],
      done: "Close the order when the whole thing has been received.",
    },
    novice: { tips: [{ text: "Partial receipts are allowed. The order stays open until you close it." }, { text: "The order names the work order it feeds. Stock has no job." }] },
    expert: { tips: [{ text: "Purchasing does not approve. Approval stays on Approvals." }] },
  },
  "approval-settings": {
    screen: "approval-settings",
    version: 1,
    purpose: "Owner and admin choose who approves, and at what amount.",
    noob: {
      steps: [
        { target: t("approval-settings-tabs"), text: "Timesheets, Expenses, Purchases and Contract review each have their own tab." },
        { target: t("approval-level"), optional: true, text: "Set the amount and the roles. Save levels keeps this tab." },
      ],
      done: "People only see approvals their level allows, in their own shop.",
    },
    novice: { tips: [{ text: "The Contract review tab holds the estimate sign-off bands that moved here from Estimate settings. The amounts you already saved stay." }] },
    expert: { tips: [{ text: "A purchasing role cannot be saved on a purchase level." }] },
  },
  feedback: {
    screen: "feedback",
    version: 2,
    purpose: "Bugs and ideas from everyone in the shop. +1 the ones you want most.",
    noob: {
      steps: [
        { target: t("feedback-counts"), text: "These counts show how many items are open, planned and done." },
        { target: h("feedback-tabs"), text: "Switch between ideas, bugs and the rest here." },
        { target: t("feedback-list"), optional: true, text: "Click +1 on anything you want too. The most wanted rise to the top." },
      ],
      done: "To post something new, use the Feedback box on your ME page.",
    },
    novice: { tips: [{ text: "New feedback is posted from the Feedback widget on ME. Drop a file on the note and it stays with that note." }] },
    expert: { tips: [{ text: "Search matches the words in every item, open or closed." }] },
  },
  "my-files": {
    screen: "my-files",
    version: 1,
    purpose: "Your private files. Only you can see them, and they're stored encrypted in the shop.",
    noob: {
      steps: [
        { target: h("files-upload"), text: "Click Upload, or drag files onto this page." },
        { target: h("files-newfolder"), text: "Make folders to keep things tidy." },
        { target: t("cubby-files"), optional: true, text: "Select a file, then Delete. It goes to Trash. Download, Cut, Copy, Paste and Rename are on the toolbar and the right-click menu." },
        { target: t("cubby-trash"), optional: true, text: "Restore puts it back. Delete forever asks first. Until then, Trash still counts against your space." },
      ],
    },
    novice: { tips: [{ text: "Big uploads can Pause and Resume." }, { text: "Office files open in the Apps editors." }] },
    expert: { tips: [{ text: "Search covers folder and file names." }, { text: "Icons view is better for photos. Details view lists them." }] },
  },

  // ---------------- Estimate ----------------
  estimates: {
    screen: "estimates",
    version: 1,
    purpose: "Every estimate in the shop. Find one or start a new one.",
    noob: {
      steps: [
        { target: h("est-finder"), optional: true, text: "Type a job number, name or client here to find an estimate." },
        { target: h("est-list"), text: "Or click any row to open it. Open estimates can still change; Purchased ones are locked." },
        { target: h("nav-page-new"), optional: true, text: "Starting fresh? Open the nine dots and click New estimate." },
      ],
    },
    novice: {
      tips: [
        { text: "The highlighted row is the last one you opened." },
        { text: "The density toggle fits more rows on screen." },
        { text: "Sort by date, or by status: won, then lost, then estimate." },
      ],
    },
    expert: {
      tips: [{ text: "Search matches number, name and client at once." }],
      shortcuts: [{ keys: "/", does: "Jump to the estimate finder" }],
    },
  },
  "new-estimate": {
    screen: "new-estimate",
    version: 1,
    purpose: "Start a new bid. A name, a customer, and this estimate due date number it.",
    greeting: "Hi, I'm crok! Let's start an estimate. Name, customer, and due date number it. I'll point the way.",
    noob: {
      steps: [
        { target: h("est-name"), advanceOn: "input", text: "Type a name for the job, like Main St panel upgrade. Names you've used before pop up as you type." },
        { target: h("est-client"), text: "Now the customer. Start typing a name or client number and click the match in the list." },
        { target: h("est-due"), text: "Pick this estimate due date. The bid is numbered once the name, customer, and date are in." },
        { target: h("est-number"), waitFor: `${h("est-number")}[data-numbered="true"]`, kettle: "celebrate", text: "See the number? Saved. This estimate opens on its page, with the same Labor and Material tabs." },
        { target: h("est-desc"), text: "Add a sentence or two about the scope. It's optional, but it helps the next person." },
        { target: h("est-files"), text: "Got drawings or a spec? Pick Upload. The file is scanned, then saved, up to 100 MB. You don't need any lines first." },
        { target: h("est-line-tabs"), optional: true, text: "Price the work by tab: Labor, Material and the rest. Pick a tab to start." },
        { target: h("est-add-line"), optional: true, text: "Fill in Description, Qty, UOM and Cost, then click Add. Labor rates fill in from Lists." },
        { target: h("est-totals"), text: "Totals build here as you go: direct cost, overhead, profit and tax." },
        { target: h("page-print"), optional: true, text: "When it's ready, Print turns it into a proposal with your letterhead and terms." },
        { target: h("page-print"), optional: true, text: "Accreditation logos (ISO, safety, trade) print in a header or footer strip. Change them per estimate in Print options." },
      ],
      fields: {
        "est-name": "What you call the job. You can change it any time.",
        "est-client": "Pick from the list. A client that isn't in CRM yet is kept, with a note.",
        "est-due": "The date this estimate is due. Change it later on the estimate while you can still edit it.",
        "est-desc": "The scope in plain words. It shows on the estimate.",
      },
      done: "Nice work, your estimate is started. Find it any time under Estimate.",
    },
    novice: {
      tips: [
        { text: "A name, a customer, and this estimate due date number the estimate. Description can wait." },
        { text: "Pick the client from the list. Not in CRM yet? Your text stays and a note says so." },
        { text: "Saving… shows while it numbers. Then you get Saved, estimate #N, or Save failed — retry." },
        { text: "Files attach to the job, not to a line, so upload before you price if you like." },
      ],
    },
    expert: {
      tips: [
        { text: "Type the client number and pick it. It's faster than the name." },
        { text: "Overhead, profit, tax and the letterhead come from Estimate Settings, so set them once." },
      ],
      shortcuts: [{ keys: "N", does: "New estimate", planned: true }],
      whatsNew: [{ version: 1, text: "A client that isn't in CRM is no longer wiped. You get a note instead." }],
    },
  },
  "estimate-desk": {
    screen: "estimate-desk",
    version: 11,
    purpose: "Build and price one estimate, publish it, and turn the winner into a job.",
    // The desk is tabs (?tab=). The base body is the Estimate tab (line items and totals). Info and Builder have panes.
    noob: {
      steps: [
        { target: t("estimate-tab-job-info"), text: "Info has the name, customer, due date, description, files and the PM. Schedule, Markup and the cost tabs sit beside it." },
        { target: h("est-line-tabs"), optional: true, text: "Price the work one tab at a time: Labor, Material and so on." },
        { target: h("est-add-line"), optional: true, text: "Fill in a line and click Add. A section's summary sits under its header in Line items." },
        { target: h("est-line-tabs"), optional: true, text: "Don't skip the Material tab. It's the catalog items the job needs, and it's usually a big piece of the price." },
        { target: h("est-add-line"), optional: true, text: "On Material, pick a catalog and type in Filter parts. A kit fills from its sub-parts. Enter the Qty and click Add." },
        { target: h("est-add-line"), optional: true, text: "Need to fix one? Click the line to change its description, Qty or cost, then save. The trash button deletes it. Ext is Qty times Cost." },
        { target: h("est-totals"), optional: true, text: "Totals update as you go. Material adds into Direct, then Business Multiplier, Overhead, Profit and Tax mark it up. By section lists each section." },
        { target: h("desk-co"), optional: true, when: "the estimate is purchased", text: "After purchase, changes go in Change orders, not the original price." },
        { target: t("revisions-header"), optional: true, kettle: "celebrate", text: "Revisions opens the drawer. Publish revision submits this bid, Accept copies it into a job, and View / Print opens its proposal." },
      ],
    },
    novice: {
      tips: [
        { text: "Your working copy isn't a revision until you Publish it." },
        { text: "An accepted estimate cannot be edited. Create revision opens a new copy for lines, costs, notes, files, or terms." },
        { text: "Accept asks for the industry. It builds the job folders and can't be changed later." },
        { text: "Material lines come from the Material editor, and Labor rates from Lists. A part missing from the list? Add it in Material first." },
        { text: "On Builder, each shell is a tile. Click it to edit parts and labor in the Builder working copy. Ask the helper for the builder walkthrough." },
      ],
    },
    panes: {
      "job-info": {
        version: 1,
        purpose: "The estimate's name, customer, due date, description, files and project manager.",
        noob: {
          steps: [
            { target: h("desk-header"), text: "Name, customer, due date, description, files and the PM are here. Save keeps the edits." },
            { target: t("revisions-header"), optional: true, text: "Revisions is in the header. Publish revision submits this bid and Accept copies it into a job." },
          ],
        },
        novice: { tips: [{ text: "A submitted or accepted estimate is read only. Create revision opens an editable copy." }] },
        expert: { tips: [] },
      },
      builder: {
        version: 1,
        purpose: "Draw the estimate: place catalog parts in shells, link them, then save the result onto the estimate's lines.",
        noob: {
          steps: [
            { target: t("builder-library"), text: "Find a part in the library, then drag it onto the canvas or click Place. With no shell yet, the Builder makes Shell 1." },
            { target: h("builder-add-shell"), optional: true, when: "the estimate can be edited", text: "Add shell makes a shell directly. For the full tree, Add area, then select it and click Add system, Add zone and Add shell." },
            { target: t("builder-canvas"), text: "Click a shell tile to open it. Drag a tile to move it. Links show how the shells connect." },
            { target: h("builder-save"), kettle: "celebrate", text: "Save to estimate writes the Builder's shells onto the estimate's lines. Until then edits stay in the Builder working copy." },
          ],
        },
        novice: { tips: [{ text: "A locked or submitted estimate opens the Builder read only. Add shell and Place are hidden." }] },
        expert: { tips: [{ text: "Load estimate lines rebuilds the shells from the estimate's lines." }] },
      },
    },
    expert: {
      tips: [
        { text: "Add a note to each revision (bid day, add-alt) so the history reads clearly." },
        { text: "Material Slicer opens its pop-out. Close returns to the previous tab. It stays before Builder, and the open tab stays in the address." },
      ],
      whatsNew: [
        { version: 3, text: "Part lists are gone. Any lines that were on a part list now show in the normal tabs, and totals are unchanged." },
        { version: 4, text: "The walkthrough now covers the Material tab: finding parts, quantities, edits and how material marks up into the total." },
        { version: 6, text: "Accept asks for the industry, then opens one job." },
        { version: 8, text: "The name, client, files and PM block rolls up. The finder stays on the Estimates list." },
        { version: 9, text: "Accept copies the estimate into a job. The estimate stays as it was accepted. Create revision opens a new copy you can change." },
        { version: 10, text: "Job info, schedule, markup, costs, and Material Slicer are tabs. The open tab stays in the address." },
        { version: 11, text: "Builder is the last tab. Place catalog parts, draw links, then Save to estimate." },
      ],
    },
  },
  material: {
    screen: "material",
    version: 2,
    purpose: "The price catalog: what you buy, what it costs, and who sells it.",
    noob: {
      steps: [
        { target: h("mat-catalog"), text: "Pick a price catalog that is in use, or All. All searches those catalogs. Retired catalogs are view only." },
        { target: h("mat-search"), text: "Type a part number or description. With All, nothing lists until you type at least 2 characters." },
        { target: h("mat-list"), text: "Click a part to edit it." },
        { target: h("mat-form"), text: "Or fill in a new one. Only Description is required." },
        { target: h("mat-save"), kettle: "celebrate", text: "Click Add (or Update when you're editing)." },
      ],
    },
    novice: {
      tips: [
        { text: "•••• means your role can't see that price." },
        { text: "Price import holds a price list until someone Approves it." },
        {
          text: "Purge unused removes every price catalog except PARTLIST, SpecialPricing, and GVOSS All Templates. It asks for your password and your default sign-in method.",
        },
        { text: "Types are company-wide. Use Untyped for blanks, and change a type on the row." },
        { text: "All catalogs names each row. Color is a second cue, not the only one." },
      ],
    },
    expert: {
      tips: [{ text: "Search also matches the manufacturer part number." }, { text: "Set default catalogs in ME, then Settings." }],
    },
  },
  assembly: {
    screen: "assembly",
    version: 2,
    purpose: "Sub-parts live on the Material screen, in the same price catalogs.",
    noob: {
      steps: [
        { target: h("mat-list"), text: "On Material, expand an item to see its sub-parts, qty, and cost." },
        { target: h("mat-form"), text: "Edit the item. Add, change, or remove sub-parts there." },
        { target: h("mat-save"), optional: true, kettle: "celebrate", text: "Save sub-parts. Clearing the last one asks you to confirm." },
      ],
    },
    novice: {
      tips: [{ text: "Any catalog item can gain sub-parts. Clearing them makes it a plain item again." }],
    },
    expert: { tips: [{ text: "A locked item stays read only until someone who can unlock it does." }] },
  },
  terms: {
    screen: "terms",
    version: 1,
    purpose: "Shop terms and conditions. They print with proposals.",
    noob: {
      steps: [
        { target: h("terms-new"), text: "Click New T&C." },
        { target: h("terms-title"), text: "Name it, like Standard terms." },
        { target: h("terms-body"), text: "Paste or type the terms." },
        { target: h("terms-save"), text: "Click Create T&C to keep it." },
        { target: h("terms-default"), optional: true, kettle: "celebrate", text: "Click Set as default so new estimates use it." },
      ],
    },
    novice: { tips: [{ text: "Estimate Settings can pick a different sheet for one proposal." }] },
    expert: { tips: [{ text: "Keep one sheet per customer type: public, private, service." }] },
  },
  scorecards: {
    screen: "scorecards",
    version: 1,
    purpose: "Decide whether a bid is worth estimating, by scoring the bid packet.",
    noob: {
      steps: [
        { target: h("score-ingest"), text: "Drop the bid packet here: one file or several. Give it a name." },
        { target: h("score-industry"), text: "Highlight an industry and a card below. Queue for GPU uses that card." },
        { target: h("score-result"), optional: true, text: "CROK reads the packet and shows what matched and what's missing." },
        { target: h("score-decide"), optional: true, text: "Click Complete estimate to bid it, or Pass." },
      ],
    },
    novice: {
      tips: [
        { text: "Reading a packet waits its turn on the shop's GPU. Big packets take longer." },
        { text: "Cards are the shop standard. Editing one needs an admin or estimator." },
      ],
    },
    expert: { tips: [{ text: "Show scanned text lets you check what the reader saw." }] },
  },
  settings: {
    screen: "settings",
    version: 6,
    purpose: "How this shop numbers estimates and what a new proposal prints. Markup is set on each estimate.",
    noob: {
      steps: [
        { target: h("po-terms"), text: "Open Proposal. Pick the terms that print on proposals." },
        { target: t("estimate-settings-tab-letterhead"), text: "Open Letterhead. Click the logo for your letterhead. Owner or admin: Remove asks before a logo leaves the library." },
        { target: t("estimate-settings-tab-number"), text: "Open Numbering. Owner or admin: set the next estimate number and an optional prefix. The preview is the next number. Click Save number format." },
        { target: t("estimate-settings-tab-accreditation"), optional: true, text: "Open Accreditation. Logos start from the admin default. Tap a logo to turn it on or off, pick header or footer, or Reset to default." },
        { target: t("estimate-settings-tab-accreditation"), optional: true, when: "owner or admin", text: "Owner or admin: upload ISO, safety and trade logos, tick which are on by default, pick header or footer, then Save defaults." },
        { target: t("estimate-settings-tab-rates"), text: "Open Rates. Added PM Inhouse and Added PM Field are percents of hours that a draft estimate adds. 10 means 10%." },
        { target: h("po-save"), kettle: "celebrate", text: "On Proposal or Letterhead, click Save settings to keep them. Numbering has its own Save number format, and Accreditation saves as you go." },
      ],
    },
    novice: { tips: [{ text: "Saving updates shop defaults. Draft estimates pick up overhead, profit, tax, and MISC. Submitted work and jobs stay." }, { text: "Letterhead already on an estimate stays until that estimate is edited." }, { text: "Accreditation changes for one estimate save right away." }, { text: "The next estimate number only moves forward. Job numbers are on Jobs, Settings, and a job that already has a number keeps it." }] },
    expert: { tips: [{ text: "Upload a letterhead and click Make default for all new proposals." }] },
  },
  proposal: {
    screen: "proposal",
    version: 1,
    purpose: "The proposal as the customer will see it.",
    noob: { steps: [] },
    novice: { tips: [{ text: "Print opens your browser's print box. Pick a printer, or Save as PDF." }] },
    expert: { tips: [{ text: "Ctrl+P or ⌘+P works too." }] },
  },
  lists: {
    screen: "lists",
    version: 2,
    purpose: "Shop rates for each estimate tab, like the Journeyman labor rate.",
    noob: {
      steps: [
        { target: h("lists-tabs"), text: "Pick the tab: Labor, Equipment and so on. Add tab is the plus on that row." },
        { target: h("lists-rows"), optional: true, when: "the tab has items", text: "Click a row to change it." },
        { target: t("lists-add"), optional: true, advanceOn: "click", text: "Click Add item (the plus above the rows) to start a new line. That opens the form." },
        { target: h("lists-form"), optional: true, when: "the form is open", waitFor: h("lists-form"), text: "Fill in Code, Name, UOM and Unit cost." },
        { target: h("lists-save"), optional: true, when: "the form is open", waitFor: h("lists-form"), kettle: "celebrate", text: "Click Add item (or Update item). New estimate lines use it right away." },
      ],
    },
    novice: {
      tips: [
        { text: "The list is shared by the shop. A new line uses the rate you see here." },
        { text: "Changing a rate doesn't change lines already on an estimate." },
        { text: "Material lives in the Material editor, not here." },
        { text: "A Chief Estimator or higher can rename a tab, or delete one that has no items. Type YES. Labor stays, because hour rates use it." },
      ],
    },
    expert: {
      tips: [{ text: "Keep codes short, like LAB-001, so they're quick to pick on a line." }],
      whatsNew: [
        {
          version: 2,
          text: "Rename and Delete sit on the tab row for a Chief Estimator or higher. Both ask for YES. Delete only works when the tab has no items. Labor stays.",
        },
      ],
    },
  },
  deploys: {
    screen: "deploys",
    version: 3,
    purpose: "What is running, what was deployed, and whether the database is caught up.",
    noob: { steps: [] },
    novice: {
      tips: [
        { text: "Times follow this device. A running deploy refreshes its log every few seconds." },
        { text: "Timeline is one chart: Live grows a % bar as work runs, Day to 30d show history, Patterns marks slow stages. Hosts shows each container." },
        { text: "Developer queues a local coder job. The result is a branch and a pull request. Nothing on this tab merges." },
      ],
    },
    expert: { tips: [{ text: "Commits waiting on main show only when a read-only GitHub token is set on the server." }] },
  },
  diagnostics: {
    screen: "diagnostics",
    version: 1,
    purpose: "Database, system, and signed-in users. The page opens on System. Red means something needs attention.",
    noob: { steps: [] },
    novice: {
      tips: [
        { text: "The dot on Diagnostics mirrors this board." },
        { text: "Authenticated Users lists MFA status. Reset and Remove people stay in CROKPIT for the owner." },
        { text: "Dependencies lists each service, how fast it answered, and which modules it affects." },
      ],
    },
    expert: { tips: [] },
  },

  // ---------------- Job, Expense, Storage ----------------
  expense: {
    screen: "expense",
    version: 1,
    purpose: "Put a receipt on the job it was for.",
    noob: {
      steps: [
        { target: h("exp-job"), text: "Pick the job you bought this for." },
        { target: h("exp-file"), text: "Choose the receipt photo or PDF." },
        { target: h("exp-add"), text: "Click Add. CROK reads it for you." },
        { target: h("exp-queue"), optional: true, text: "Check the vendor, total and category, then click Accept to post it to the job." },
        { target: h("exp-posted"), optional: true, kettle: "celebrate", text: "Posted receipts show under On jobs." },
      ],
    },
    novice: {
      tips: [
        { text: "Needs review means the reader wasn't sure of the vendor, so type it in." },
        { text: "A receipt is a cost on the job, not a bid line." },
      ],
    },
    expert: { tips: [{ text: "Skip leaves a receipt in the queue for later." }] },
  },
  storage: {
    screen: "storage",
    version: 1,
    purpose: "Send a file to anyone, safely: it's locked with a password and deletes itself.",
    noob: {
      steps: [
        { target: h("drop-file"), text: "Choose the file to send." },
        { target: h("drop-desc"), text: "Say what it is." },
        { target: h("drop-pass"), text: "Make a password (8+ characters). Send it to the person separately, by text or phone." },
        { target: h("drop-days"), text: "Pick how long it stays." },
        { target: h("drop-submit"), kettle: "celebrate", text: "Click Drop." },
      ],
    },
    novice: { tips: [{ text: "Expired drops delete themselves." }, { text: "How it works? explains what the other person sees." }] },
    expert: { tips: [{ text: "Pick the shortest Keep time that works." }] },
  },
  field: {
    screen: "field",
    version: 2,
    purpose: "Your jobs and their files. Financials is there for people who run the job.",
    noob: {
      steps: [
        { target: t("jobs-expand"), optional: true, when: "the jobs list is hidden", text: "The jobs list is tucked away. Click Show jobs list, the Jobs tab on the left, to bring it back. Then click Show me how again for the list steps." },
        { target: t("job-list-controls"), optional: true, when: "the jobs list is showing", text: "My jobs shows the jobs you're on. All jobs shows everything, by year." },
        { target: h("job-filter"), optional: true, when: "the jobs list is showing", text: "Type a job number, name or client to find it." },
        { target: h("job-list"), optional: true, when: "the jobs list is showing", text: "Click a job to open its folders." },
        { target: h("job-folders"), optional: true, text: "Folders on the left, files on the right. Right-click for cut, copy and paste." },
        { target: h("job-add-files"), optional: true, text: "Click Upload, or drop files, to add them to the open folder." },
        { target: h("job-checkout"), optional: true, text: "Going to edit a file? Right-click it and choose Check out, then Check in the new version. The Status column shows who has it." },
        { target: h("job-financials"), optional: true, text: "Financials shows order, cost, and contribution. A question mark explains each line." },
      ],
    },
    novice: {
      tips: [
        { text: "Latest is the version in use. Older ones stay underneath." },
        { text: "All Jobs shows every job, not just yours." },
        { text: "Financials is for this job's project manager, a manager, an admin, or an owner." },
        { text: "The star is your favorite. Pie opens financials. Info and Notes sit on the row." },
      ],
    },
    expert: {
      tips: [
        { text: "Drop several files at once on a folder." },
        { text: "Not tracked yet means that figure is not stored. It is never shown as zero." },
      ],
      whatsNew: [
        { version: 2, text: "Financials lists order, cost, and contribution. Favorites sort to the top of the job list." },
      ],
    },
  },
  "field-all": {
    screen: "field-all",
    version: 2,
    purpose: "Every job in the shop, its files, and financials for people who run the job.",
    noob: {
      steps: [
        { target: h("job-filter"), text: "Type a job number, name or client to find it." },
        { target: h("job-year"), optional: true, text: "Older job? Change the year." },
        { target: h("job-list"), optional: true, text: "Click a job to open its folders." },
        { target: h("job-folders"), optional: true, text: "Folders on the left, files on the right. Right-click for cut, copy and paste." },
      ],
    },
    novice: {
      tips: [
        { text: "Latest is the version in use. Older ones stay underneath." },
        { text: "Financials is for this job's project manager, a manager, an admin, or an owner." },
      ],
    },
    expert: {
      tips: [
        { text: "The folders, cost codes and starter files a new job gets are set in Jobs, Settings." },
        { text: "Not tracked yet means that figure is not stored. It is never shown as zero." },
      ],
      whatsNew: [{ version: 2, text: "Financials and the row icons are on every job. Favorites sort to the top." }],
    },
  },

  // ---------------- Chat ----------------
  chat: {
    screen: "chat",
    version: 1,
    purpose: "Company channels with topics, plus private shop threads and calls.",
    noob: {
      steps: [
        { target: h("chat-channels"), text: "Channels are the company board. Open one to see its topics." },
        { target: h("chat-search"), text: "Search finds messages you can already see. A private channel stays out until you are in it." },
        { target: h("chat-topics"), optional: true, text: "A topic is one conversation. Start topic opens one. Reply stays in it." },
        { target: h("chat-new"), text: "New starts a private thread with someone in the shop." },
        { target: h("chat-threads"), text: "Pick a person and click Message, or pick a few and click Group. Your chats list here." },
        { target: h("chat-compose"), optional: true, text: "Type and press Send." },
        { target: h("chat-topic-compose"), optional: true, text: "A reply stays in the open topic." },
        { target: h("chat-call"), optional: true, text: "The phone and camera buttons start a voice or video call (one-on-one only)." },
        { target: h("chat-group-call"), optional: true, text: "In a group thread, Group call starts a meeting when group video is on." },
      ],
    },
    novice: {
      tips: [
        { text: "Calls ring this browser. Change that in Chat Settings." },
        { text: "Join a public channel before you start a topic or reply." },
      ],
    },
    expert: {
      tips: [
        { text: "Name group chats so they're easy to find." },
        { text: "Group meetings need the video server. One-to-one calls do not." },
        { text: "Owners and admins can rename a topic or move a message to another topic." },
      ],
    },
  },
  "chat-settings": {
    screen: "chat-settings",
    version: 1,
    purpose: "How chat shows you and rings you.",
    noob: {
      steps: [
        { target: h("chatset-roster"), text: "Show as active or away to the shop." },
        { target: h("chatset-ring"), text: "Ring this browser, or just show a banner." },
        { target: h("chatset-prefer"), text: "Pick video or voice for your calls." },
        { target: h("chatset-notify"), text: "Browser notifications stay off until you turn them on and allow them here." },
        { target: h("chatset-save"), kettle: "celebrate", text: "A change saves on its own. Saved shows here." },
      ],
    },
    novice: { tips: [{ text: "These settings are yours only." }] },
    expert: { tips: [] },
  },

  // ---------------- CRM ----------------
  crm: {
    screen: "crm",
    version: 1,
    purpose: "Clients, their people, notes and follow-ups, and every bid from lead to won or lost.",
    greeting: "Hi, I'm crok! This is where clients and bids live before they become jobs. Want a quick tour?",
    noob: {
      steps: [
        { target: h("crm-new-account"), optional: true, text: "Start with New account for each client. Add their people with phones, emails and a role." },
        { target: h("crm-new-opp"), optional: true, text: "New opportunity is a bid you're chasing. It starts as a Lead." },
        { target: h("crm-pipeline"), optional: true, kettle: "point", text: "Drag a card from Lead to Quoted, Won or Lost. On a phone, press and hold the card first. Won and Lost ask why." },
        { target: h("crm-views"), text: "Switch to List, Accounts, My follow-ups or Dashboard here." },
        { target: h("crm-followups"), optional: true, text: "My follow-ups is your to-do list. Drag the grip to put them in order and tick them off when done." },
        { target: h("crm-client-work"), optional: true, kettle: "celebrate", text: "On a client's page you'll see their estimates, jobs and change orders in one place." },
      ],
      done: "That's it. Open a client any time to log a call or a note.",
    },
    novice: {
      tips: [
        { text: "Link an opportunity to its estimate and it moves to Quoted on its own." },
        { text: "Drag contacts on a client's page so the person you call first is on top." },
        { text: "A task can be assigned to someone else in the shop; it shows on their follow-ups." },
      ],
    },
    expert: {
      tips: [
        { text: "Every open bid should have a next task. Bids without one are listed on My follow-ups." },
        { text: "Keyboard drag: focus a card or grip, press Space, use the arrows, then Space to drop." },
      ],
    },
  },

  // ---------------- Time ----------------
  time: {
    screen: "time",
    version: 1,
    purpose: "Put your hours on the right job, then submit the week.",
    greeting: "Hi, I'm crok! This is where your hours go. A minute of setup and you'll log time in seconds. Want me to walk you through it?",
    mobileBelow: 1024,
    noob: {
      steps: [
        // Desktop drag sheet (1024px and up)
        { device: "desktop", target: h("time-week"), text: "This is your week. ST is straight time out of 40, and OT is overtime. Prev and Next change weeks." },
        { device: "desktop", target: h("time-days"), advanceOn: "click", text: "Click the day you're entering time for. A day's box gets a highlighted outline once it reaches 8 hours." },
        { device: "desktop", target: h("time-jobs"), text: "Your jobs are here. Favorites shows the ones you starred. All jobs shows everything; ☆ stars a job." },
        { device: "desktop", target: h("time-grid"), kettle: "point", text: "Pick the job, category and cost code, then click the first quarter of your day, like 6:00 AM. It lights up as your start." },
        { device: "desktop", target: h("time-grid"), kettle: "point", text: "Click the last quarter you worked, like 3:00 PM. Every quarter through it is saved. Esc, or the start again, cancels." },
        { device: "desktop", target: h("time-grid"), kettle: "point", text: "Took a lunch? Double-click each quarter you were off, 12:00 to 12:45. The day splits in two. Touch: press and hold. Double-click an empty one to add it." },
        { device: "desktop", target: h("time-day-list"), kettle: "celebrate", text: "Saved! Entries and the day's totals update as you click. Remove still deletes a whole entry." },
        { device: "desktop", target: h("time-submit"), text: "When the week is done, click Submit week, check the totals, then Confirm submit. It locks the week." },
        // Phones and tablets
        { device: "mobile", target: h("time-clock"), text: "Starting work now? Pick your job or task and a category, then tap Clock in now. Tap Clock out when you stop." },
        { device: "mobile", target: h("time-days"), text: "Entering time for another day? Tap the day. The arrows change the week." },
        { device: "mobile", target: h("time-add"), optional: true, advanceOn: "click", text: "Tap Add time to type in hours you already worked." },
        { device: "mobile", target: h("time-form-job"), optional: true, text: "Pick the job. Tasks (no job) are at the bottom and don't need a category." },
        { device: "mobile", target: h("time-form-mode"), optional: true, text: "Choose Start & end if you know the times, or Hours if you only know the total." },
        { device: "mobile", target: h("time-form-pay"), optional: true, text: "Leave Straight time on unless this is overtime." },
        { device: "mobile", target: h("time-form-save"), optional: true, kettle: "celebrate", text: "Tap Save time. Done! It shows on the day above." },
        { device: "mobile", target: h("time-entries"), optional: true, text: "Made a mistake? Tap Edit, or tap Delete and then Tap to delete." },
        { device: "mobile", target: h("time-submit"), optional: true, text: "End of the week: Submit week…, then Confirm submit. After that the week is read only." },
      ],
      fields: {
        "time-hours-toggle": "Worked early or late? All hours shows the whole day.",
        "time-form-hours": "Quarter hours work: 7.5 or 8.25. From 0.25 to 16.",
        "time-form-end": "Worked past midnight? Save two entries, one before and one after midnight.",
      },
      done: "That's it. Job, category, cost code, then the start and the stop. You've got this.",
    },
    novice: {
      tips: [
        { device: "desktop", text: "Enter the whole day in two clicks, first and last quarter, then double-click lunch or personal time to take it out." },
        { device: "desktop", text: "Your job, category and cost code stay picked after a save, so the next span is quick." },
        { device: "desktop", text: "Drag a box by its grip, drag the corner to resize, and pin to lock it. Reset layout puts the four boxes back in a row." },
        { device: "desktop", text: "Can't see 5:00 AM? All hours opens the whole day." },
        { text: "Star ☆ your everyday jobs so Favorites stays short." },
        { text: "Submit week locks the week. Straight time balances to 40, and overtime stays separate." },
        { device: "mobile", text: "Delete asks twice on a phone: Delete, then Tap to delete." },
      ],
    },
    expert: {
      tips: [
        { device: "desktop", text: "Quarters used by another entry are skipped when you fill a span, so lay the day down first and fix the gaps after." },
        { device: "desktop", text: "You can still drag a job or category onto the grid, and drag either end of a marked block to stretch it." },
        { text: "The shop's AM/PM or military clock is under Settings on the shop desk. The hours your Time grid shows are under ME, then Settings, then My Shift." },
        { device: "mobile", text: "Hours mode is the fastest way in when you already know the total." },
      ],
      shortcuts: [
        { keys: "← / →", does: "Previous or next week", planned: true },
        { keys: "T", does: "This week", planned: true },
        { keys: "1–7", does: "Pick Monday to Sunday", planned: true },
        { keys: "Enter / Space", does: "On a quarter: mark the start, then the last quarter" },
        { keys: "Shift+Enter / Delete", does: "On a quarter: add or remove just that quarter" },
        { keys: "Esc", does: "Cancel a marked start" },
      ],
      whatsNew: [{ version: 1, text: "Phones and tablets get tap-only time entry with Clock in and Clock out." }],
    },
  },
  labor: {
    screen: "labor",
    version: 2,
    purpose: "See who is on which job, how full the shop is, and how that compares with hours clocked.",
    greeting: "Hi, I'm crok! This is Labor & Resources. Want a quick look at the board?",
    noob: {
      steps: [
        { target: h("labor-tabs"), text: "Board is the schedule. Utilization is how full the shop is. Planned vs actual compares the plan with Time." },
        { target: h("labor-window"), text: "Prev, Today and Next move the window. Pick 2 to 12 weeks, or 3, 6, 9, or 12 months. Day or Week changes the columns on a week view." },
        { target: t("labor-board"), text: "Each row is a person. A bar is a job. An empty stretch is time with no assignment. Red means that stretch is over 100%." },
        { target: h("labor-add"), optional: true, text: "Add opens a panel. Pick the person, the job, the dates and the percent, then Add. Save keeps an edit. Delete removes it." },
      ],
      done: "That's the board. It opens on 4 weeks. Utilization opens on 12 weeks until you pick a range.",
    },
    novice: {
      tips: [
        { text: "Filter by trade or job. A red stretch stays red even when a bar is filtered off." },
        { text: "Bench is anyone under half assigned for the range you picked, from 2 weeks to 12 months." },
      ],
    },
    expert: {
      tips: [
        { text: "2 to 12 weeks keep Day or Week columns. 3 months shows weeks. 6, 9, and 12 months show one column a month." },
        { text: "Weekdays and hours per day are a shop setting. Owners and admins save them on Utilization." },
        { text: "Planned hours skip weekends unless the shop counts those days. Clocked hours still count. Planned vs actual keeps its own dates." },
      ],
      whatsNew: [{ version: 2, text: "3, 6, 9, and 12 months sit beside 2 to 12 weeks. The board still opens on 4 weeks. Utilization still opens on 12 weeks." }],
    },
  },
  "time-settings": {
    screen: "time-settings",
    version: 1,
    purpose: "The hours the Time grid shows for you. The shop sets the clock and overtime.",
    noob: {
      steps: [
        { target: h("timeset-hours"), kettle: "celebrate", text: "Pick Day, Night or All for the Time grid. Drag the bar to set that shift." },
      ],
    },
    novice: { tips: [{ text: "The week start, the day length and overtime belong to the shop." }] },
    expert: { tips: [{ text: "Owner and Admin set them on Shop desk settings, under Time." }] },
  },

  // ---------------- Apps ----------------
  apps: {
    screen: "apps",
    version: 2,
    purpose: "Your own office suite in the browser: spreadsheets, documents, slides and PDFs. Windows, Software, Company Map and Local AI are in the Applications flyout.",
    noob: {
      steps: [],
    },
    novice: { tips: [{ text: "Finished file that belongs to a job? Use File → Save copy as… in the editor and pick that job's folder." }] },
    expert: { tips: [{ text: "Local AI, when it shows, is a private assistant on the shop's own server." }] },
  },
  "apps-spreadsheet": office("apps-spreadsheet", "spreadsheets"),
  "apps-document": office("apps-document", "documents"),
  "apps-slides": office("apps-slides", "slide shows"),
  "apps-pdf": office("apps-pdf", "PDFs"),
  "apps-windows": {
    screen: "apps-windows",
    version: 3,
    purpose: "A remote Windows desktop for programs that only run on Windows.",
    noob: {
      steps: [
        { target: h("win-open"), text: "Open Windows. It stays in CROK and is already signed in." },
        { target: h("win-open"), text: "If the desktop drops, CROK reconnects. Try again if the machine is not answering." },
      ],
    },
    novice: { tips: [{ text: "Allow pop-ups for CROK if a separate window does not open." }] },
    expert: {
      tips: [{ text: "Windows shows in the menu only for people with Windows access." }],
      whatsNew: [{ version: 3, text: "CROK keeps the Windows desktop and reconnects when the session drops." }],
    },
  },
  "company-map": {
    screen: "company-map",
    version: 2,
    purpose: "A private globe of the company's offices, open worksites, prospects, and places people recommend.",
    greeting: "This is the company map. Turn layers on and off at the top. The list beside the map follows the same layers.",
    noob: {
      steps: [
        { target: h("company-map-layers"), text: "Each layer has its own shape: square offices, triangle worksites, diamond prospects, round favorites." },
        { target: h("company-map-zoom"), text: "Zoom sets how close a fly-to lands: Region, City, Neighborhood, or Street." },
        { target: h("company-map-list"), text: "Click a row to fly to it. The arrow on a row opens directions in this device's maps app." },
        { target: h("company-map-globe"), text: "If your role allows it, right-click the map to add a favorite. Rate it with one to five stars, and comment with a thumbs up or down." },
      ],
    },
    novice: {
      tips: [
        { text: "The Viewer role can read comments but cannot add a favorite, rate or comment." },
        { text: "Near me asks for your location once to sort the list. It is not saved or sent." },
        { text: "Zoom on the toolbar is how close a row, a pin, or Near me flies in. It stays on this device for you." },
        { text: "Select a pin and drag it to correct it, if your role can move that pin." },
      ],
    },
    expert: {
      tips: [{ text: "Addresses are looked up only by the self-hosted geocoder this install names. Without one, place pins by hand." }],
      whatsNew: [{ version: 2, text: "The toolbar Zoom menu sets Region, City, Neighborhood, or Street for every fly-to." }],
    },
  },
  software: {
    screen: "software",
    version: 1,
    purpose: "Shop copies of Windows and Linux applications. License keys are not stored here.",
    greeting: "This is the shop software library. Windows and Linux each have a list.",
    noob: {
      steps: [
        { target: h("software-tabs"), text: "Windows and Linux list what you can download. Manage is for an owner or admin." },
        { target: h("software-search"), text: "Search and the category list narrow the shelf." },
        { target: h("software-list"), text: "Copy sha256 after a download to check the file." },
      ],
    },
    novice: {
      tips: [
        { text: "No file yet means the entry is only a catalog row. An owner uploads the package." },
        { text: "Add licensed tools such as Studio 5000 on Manage. Do not paste a license key." },
      ],
    },
    expert: {
      tips: [
        { text: "Fetch accepts only an official host baked into CROK. Any other address is refused." },
        { text: "A file over 2 GB is refused. Upload the extracted package files instead." },
      ],
    },
  },
  "apps-local-ai": {
    screen: "apps-local-ai",
    version: 6,
    purpose: "A private chat, image library, and studio on the shop server. Your chat list is yours alone.",
    noob: {
      steps: [
        { target: h("ai-threads"), text: "Your chats are listed here. On a phone they sit in a row above the conversation." },
        { target: h("ai-composer"), text: "Ask about an indexed document and click Send. The source file and page show under the answer." },
        { target: h("ai-images"), text: "Open Images to draw a picture. It waits in line if chat is using the GPU." },
        { target: h("ai-studio"), text: "Studio makes a picture or a short video on the shop GPU. The file stays in My Files, in AI Studio." },
      ],
    },
    novice: {
      tips: [
        { text: "Delete removes the chat from your list. The shop keeps an audit log of questions asked, and an owner can export it. The answers stay with your chat." },
        { text: "Download keeps a picture, or Save to job puts it on that job's files." },
        { text: "Cancel stops your own studio job. An owner or admin can cancel someone else's." },
        { text: "On Models, rename a saved model from its menu. One enabled local model can be marked Default." },
      ],
    },
    expert: {
      tips: [
        { text: "Owners index folders on Documents. CUI and ITAR stay off until controlled indexing is on." },
        { text: "Only the software owner can turn Grok on under Models. CUI and ITAR stay on the local model." },
        { text: "A chat waits out the current studio render, then goes ahead of the next one." },
      ],
      whatsNew: [
        { version: 3, text: "Grok can be turned on under Models. Restricted text stays on the local model." },
        { version: 4, text: "Only the software owner can turn Grok on. Restricted text stays on the local model." },
        { version: 5, text: "A saved model can be renamed, and one enabled local model can be the Default." },
        { version: 6, text: "Studio makes a picture or a short video on the shop GPU and keeps it in My Files." },
      ],
    },
  },
  "apps-doc": {
    screen: "apps-doc",
    version: 1,
    purpose: "A quick page for notes and letters. The draft stays on this browser.",
    noob: {
      steps: [
        { target: h("doc-title"), text: "Give the page a title." },
        { target: h("doc-page"), text: "Click the page and type. The buttons above make text bold, add lists or a table." },
        { target: h("doc-save"), kettle: "celebrate", text: "Click Save Word when you need a file to send or keep." },
      ],
    },
    novice: { tips: [{ text: "The draft lives on this browser only. Save Word to keep a real copy." }] },
    expert: { tips: [{ text: "Open loads an HTML, text or Word file into the page." }] },
  },

  // ---------------- Reports, Account ----------------
  reports: {
    screen: "reports",
    version: 1,
    purpose: "Build your own reports from CROK data and export them.",
    noob: {
      steps: [
        { target: h("rep-list"), text: "Pick a ready-made report, or click New report." },
        { target: h("rep-columns"), text: "Choose the data, then drag columns into the report, or double-click them." },
        { target: h("rep-filters"), optional: true, text: "Use + Filter to narrow it down." },
        { target: h("rep-run"), optional: true, text: "Click Run to see the rows." },
        { target: h("rep-save"), optional: true, text: "Click Save to keep it in My reports." },
        { target: h("rep-export"), optional: true, kettle: "celebrate", text: "CSV or Excel downloads it." },
      ],
    },
    novice: {
      tips: [
        { text: "Built-in reports can't be changed, but Save as… makes your own copy." },
        { text: "Group rows first, then add totals." },
      ],
    },
    expert: {
      tips: [{ text: "Share with shop puts a report in Shop reports for everyone." }, { text: "Max rows keeps big tables fast." }],
    },
  },
  account: {
    screen: "account",
    version: 1,
    purpose: "The shop's books: job costs, overhead, bills, invoices, reports and settings.",
    noob: { steps: [{ target: h("account-books"), text: "Pick a tab up top: Job costs, AP, AR, Reports, Import and the rest." }] },
    novice: { tips: [{ text: "Receipts accepted in Expense post here on their own." }] },
    expert: { tips: [] },
    panes: {
      import: {
        version: 1,
        purpose: "Bring in your old books: accounts, vendors, customers, open bills and invoices, and opening balances.",
        greeting: "Hi, I'm crok! Moving your books in? I'll walk you through it.",
        noob: {
          steps: [
            { target: h("account-import-file"), text: "Pick what you're importing and where it came from, choose the file, then click Upload." },
            { target: h("account-import-map"), optional: true, when: "after a file is uploaded", text: "Match each CROK field to a column. Click Check again after a change. Save mapping to reuse it." },
            { target: h("account-import-preview"), optional: true, when: "after a file is uploaded", text: "Red rows have a problem. Grey rows are already in CROK and get skipped." },
            { target: h("account-import-commit"), optional: true, when: "after a file is uploaded", kettle: "celebrate", text: "If rows have errors, tick Leave out the rows with errors. Confirm your sign-in, then click Import N rows (Post opening balances for a trial balance)." },
          ],
          done: "Do accounts first, then vendors and customers, open bills and invoices, and the trial balance last.",
        },
        novice: {
          tips: [
            { text: "QuickBooks, Xero, Sage, FreshBooks and Wave exports are matched by their column names." },
            { text: "The opening trial balance shows a dry run first. Anything off goes to Opening balance equity." },
            { text: "Nothing is saved until you click Import N rows. Discard throws the upload away." },
          ],
        },
        expert: { tips: [{ text: "Saved mappings go by column name, so next month's export still lines up." }] },
      },
    },
  },

  import: {
    screen: "import",
    version: 1,
    purpose: "Bring CRM, jobs, time, the roster and parts in from a file. Owner and Admin only.",
    greeting: "Hi, I'm crok! One step at a time, and nothing is saved until you click Import.",
    noob: {
      steps: [
        { target: h("import-wizard"), title: "Import, part 1 of 5: Choose", text: "Pick what is in the file and which system it came from, then click Next." },
        { target: h("import-wizard"), title: "Import, part 2 of 5: File", text: "Choose the file. For lines, enter the estimate number. Then click Upload." },
        { target: h("import-wizard"), title: "Import, part 3 of 5: Map", text: "Match each field to a column and click Save. Preview stays off until you save." },
        { target: h("import-wizard"), title: "Import, part 4 of 5: Preview", text: "Read the rows. Confirm with your sign-in method, then click Import when nothing is in error. Nothing is saved before that." },
        { target: h("import-wizard"), title: "Import, part 5 of 5: Done", kettle: "celebrate", text: "Undo this import puts that batch back, when the rows can be removed." },
        { target: h("import-live-link"), optional: true, when: "Live connections is offered on the Choose part", text: "Live connections opens the connections page. They stay off until credentials are saved. Pull brings rows in to preview. Secrets stay on the server." },
      ],
    },
    novice: { tips: [{ text: "A file from Xero is stamped so Local AI leaves those rows out." }, { text: "A live connection stays off until an Owner or Admin saves credentials." }] },
    expert: { tips: [{ text: "One bad row stops the whole batch. Nothing is half-saved." }] },
  },

  // ---------------- CROKPIT (owner) ----------------
  surveys: {
    screen: "surveys",
    version: 1,
    purpose: "Ask the shop a few questions, pick who answers, and read the results.",
    noob: {
      steps: [
        { target: h("survey-tabs"), text: "Surveys lists what is open for you. New writes one. Results counts the answers." },
        { target: h("survey-tabs"), text: "Anonymous hides names. Named shows who said what." },
      ],
    },
    novice: { tips: [{ text: "Choice, multi-choice, rating, and text. Open and close are on your clock." }] },
    expert: { tips: [{ text: "A role or department is whoever has it when they open the survey." }] },
  },
  banners: {
    screen: "banners",
    version: 1,
    purpose: "Post a notice across the top of CROK for a stretch of time.",
    noob: {
      steps: [
        { target: h("banner-tabs"), text: "Scheduled lists notices. New writes one when you can edit." },
        { target: h("banner-bar"), optional: true, text: "Dismiss hides it until you close the browser. Mute a person or a type under Settings." },
      ],
    },
    novice: { tips: [{ text: "Critical is red. A timesheet rule drops off once that week has time entered." }] },
    expert: { tips: [{ text: "Mute lives on your settings, so a notice from one person can stay quiet." }] },
  },
  manufacture: {
    screen: "manufacture",
    version: 1,
    purpose: "Work orders, routing, UL programs, and the traveler. UL and General stay in separate folders.",
    noob: {
      steps: [
        { target: h("manufacture-tabs"), text: "Floor is the work orders. Routing holds templates. UL holds programs, SCCR, and labels. Quality holds checklists and nonconformance." },
        { target: h("manufacture-quality"), text: "Open Quality for a QC template or an NCR. Open a work order, then QC, to record pass, fail, or N/A." },
        { target: h("manufacture-routing"), text: "Open Routing to add a template or copy it onto a work order. Print traveler lists the steps, the kit, and the sign-off boxes." },
        { target: h("manufacture-ul"), text: "Open UL for programs, component approvals, the SCCR worksheet, and label serials." },
        { target: h("manufacture-tree"), text: "Right-click a folder. The menu shows only what your level allows." },
        { target: h("mfg-events-tab"), text: "Events lists what the floor sent. The mark and the word say the status. Right-click a handoff to accept it when your level allows." },
        { target: h("manufacture-bom"), optional: true, when: "a work order is open in the focus view", text: "In an open work order, BOM is the part list. Shortage, next to it, requests parts, and Purchasing off keeps the list and CSV. Pick pulls a line." },
      ],
    },
    novice: { tips: [{ text: "A closed module answers Not found. Opening it is a company module switch." }, { text: "A purchase request groups shortages by vendor. A second submit reuses the open one." }] },
    expert: { tips: [{ text: "A work order step on time is optional. Week totals and overtime stay on the hours." }] },
  },
  receiving: {
    screen: "receiving",
    version: 1,
    purpose: "Receipts, inspection, bins, and the stock ledger.",
    noob: {
      steps: [
        { target: h("receiving-tabs"), text: "Incoming holds receipts. Inventory is locations and bins. Ledger lists movements." },
        { target: h("receiving-tree"), text: "Right-click a folder. New receipt is edit. Inspect and Put away are admin." },
        { target: h("receiving-tab-inventory"), text: "Inventory: on-hand sits under the bin. Adjust waits on Approvals. The word sits with the mark." },
        { target: h("receiving-tab-ledger"), text: "Ledger: each row is a movement. Import and Delete ledger rows ask for the passkey." },
      ],
    },
    novice: { tips: [{ text: "A hold opens a nonconformance and stays out of on-hand." }] },
    expert: { tips: [{ text: "A purchase-order receipt uses the material id and posts the purchasing line." }] },
  },
  shipping: {
    screen: "shipping",
    version: 2,
    purpose: "Pack and ship from a work order, a job, or ad hoc. The job is told when the goods leave.",
    noob: {
      steps: [
        { target: h("shipping-tree"), text: "Outgoing holds Draft, Packed, Shipped, Delivered, and Cancelled. Right-click shows only your level." },
        { target: h("shipping-tree"), text: "Open a shipment for packages, tracking, the packing list, and the bill of lading." },
      ],
    },
    novice: { tips: [{ text: "Ship, Mark delivered, and Void label stay off the menu until the level is admin. Proof is added after it ships." }] },
    expert: { tips: [{ text: "Receiving off keeps lines as descriptions and skips the stock ledger. A short bin is refused. Ship anyway is the admin override and asks for the passkey." }] },
  },
  engineering: {
    screen: "engineering",
    version: 3,
    purpose: "CROK Vault: any file, vault folders, and import. Check a file out, check it in, and move a revision forward.",
    // The base body is the Library tab. Compare and Settings are tabs of their own (?tab=), so each has a pane:
    // a step can only point at what is on screen, and each tab shows different controls.
    noob: {
      steps: [
        { target: h("drawing-register"), text: "Library is the first tab. Find, Job, Status and Checkout narrow the list. Add file puts a file of any type in the open folder." },
        { target: h("vault-checkout"), text: "Checkout narrows the list to files that are checked out, or only the ones you have out." },
        { target: t("engineering-tab-compare"), optional: true, text: "Compare is the next tab. Right-click a file for Set as A, Set as B or Compare with…, or pick both on that tab." },
        { target: h("vault-settings"), optional: true, text: "Settings is for people who can change vault settings. Keep, Holds, Purge, Import, Structure and Title block are inside it." },
      ],
    },
    novice: { tips: [{ text: "Approve and issue show for a CAD Manager, admin, or owner, and never on your own revision. A legal hold keeps a drawing out of purge." }] },
    expert: { tips: [{ text: "Force-unlock asks for the passkey. Purge shows the dry run first. Nothing is deleted until you confirm." }] },
    panes: {
      compare: {
        version: 1,
        purpose: "Compare two drawings, or two revisions of one. Nothing is merged or changed.",
        noob: {
          steps: [
            { target: t("vault-compare-pick-a"), text: "Pick the older drawing as A. Find narrows the list. Revision picks which one; Newest is the default." },
            { target: t("vault-compare-pick-b"), text: "Pick the newer drawing as B the same way." },
            { target: t("vault-compare-open"), text: "Click Compare. It opens side by side, with Overlay and Changes beside it. Swap A and B flips them." },
          ],
        },
        novice: { tips: [{ text: "You can also right-click a file in Library and choose Set as A or Set as B." }] },
        expert: { tips: [{ text: "Compare with… on a file in Library opens this tab with that file already set as A." }] },
      },
      settings: {
        version: 1,
        purpose: "Vault settings for people who can change them: how long revisions are kept, holds, purge, import, structure and the title block.",
        noob: {
          steps: [
            { target: t("engineering-tab-keep"), optional: true, text: "Keep sets the check-out expiry, the max file size, the Retention rule and which file types are blocked. Save stays with the fields." },
            { target: t("engineering-tab-holds"), optional: true, text: "Holds keeps a drawing out of purge until the hold is lifted." },
            { target: t("engineering-tab-purge"), optional: true, text: "Purge shows a dry run first. Nothing is deleted until you confirm." },
            { target: t("engineering-tab-import"), optional: true, text: "Import brings in files from a source you pick, with a CSV to map. A blank column can come from the title block; the CSV wins when both are filled." },
            { target: t("engineering-tab-structure"), optional: true, text: "Structure sets templates, the number pattern, properties, and who may move a state. Folders are managed in Library." },
            { target: t("engineering-tab-title"), optional: true, text: "Title block: the tag map fills blank columns. Reading title blocks during import can be turned off." },
          ],
        },
        novice: { tips: [{ text: "Which of these tabs show depends on your Engineering level. A tab you cannot use is not listed." }] },
        expert: { tips: [{ text: "Force-unlock and Purge ask for the passkey. Purge shows the dry run first." }] },
      },
    },
  },
  crok: {
    screen: "crok",
    ...crokPeople,
    panes: {
      people: crokPeople,
      modules: {
        version: 1,
        purpose: "Every part of CROK and where it stands: Live, Beta, In progress, Planned or Hidden.",
        noob: {
          steps: [
            { target: h("modules-list"), text: "Each row is a module or feature, with its status, where it lives and what it does." },
            { target: h("modules-list"), optional: true, text: "Change a status to override it for the company. Planned, In progress and Hidden stay off the rail." },
            { target: h("modules-hosting"), optional: true, kettle: "celebrate", text: "Hosting notes live at the bottom. No container is started from here." },
          ],
        },
        novice: {
          tips: [
            { text: "Live and Beta open only for people whose role grants the tab. Set that in Roles." },
            { text: "Badges sits beside Volumes. IT Admin sets bronze, silver, and gold." },
          ],
        },
        expert: { tips: [{ text: "Me, CROKPIT and Sandbox are always on and can't be overridden." }] },
      },
      org: {
        version: 1,
        purpose: "Managers each have their own card. Other people share a group card by role under that manager.",
        greeting: "This is the org chart. Want a quick look?",
        noob: {
          steps: [
            { target: h("org-search"), text: "Type a name in Find. That person is marked Match on every role they hold." },
            { target: h("org-fit"), text: "Fit puts the whole chart on screen. Drag the chart to move it. Zoom in and Zoom out sit beside Fit." },
            { target: h("org-chart"), text: "A Manager card is one person. A Group card lists the others side by side. Collapse hides the cards under that box." },
            { target: h("org-export"), text: "Print opens a paper copy you can save as PDF. PNG downloads a picture." },
          ],
        },
        novice: { tips: [{ text: "Owner or Admin can drag a person onto a manager or a group. That saves who they report to." }] },
        expert: { tips: [{ text: "A percent or a rank does not change the width. People on the same level stay side by side." }] },
      },
      roles: {
        version: 1,
        purpose: "Roles set which tabs a person sees and which prices are hidden.",
        noob: {
          steps: [
            { target: h("roles-new"), optional: true, text: "Pick a role on the left, or type a name under New role to make one." },
            { target: h("roles-tabs"), optional: true, text: "Turn each tab on or off for this role." },
            { target: h("roles-save"), optional: true, kettle: "celebrate", text: "Click Save defaults, then Apply to update everyone already on the role." },
          ],
        },
        novice: { tips: [{ text: "Obscure hides prices (cost, vendor, profit) on a screen without hiding the screen." }] },
        expert: { tips: [{ text: "Saving a role doesn't change people until you click Apply." }] },
      },
      settings: {
        version: 1,
        purpose: "Your company's record. CROK and Storage are always on.",
        noob: { steps: [] },
        novice: { tips: [] },
        expert: { tips: [] },
      },
      log: {
        version: 1,
        purpose: "Everything people changed, in plain sentences, newest first.",
        noob: { steps: [] },
        novice: { tips: [{ text: "Estimates, files, time and settings changes all show here." }] },
        expert: { tips: [] },
      },
      // Waiting for sign-off: purpose line only.
      employees: pending("Record: each person's employee record, on the People screen."),
      pid: pending("PID: company output against its target, what the controller says to do, and the knobs to tune it."),
      lock: pending("Lock: MFA list and Remove people. Same tools live under Diagnostics → Authenticated Users."),
    },
  },
};

/**
 * What the helper says on CROKPIT to anyone who is not the owner (demo visitors included).
 * The page only shows the owner-only notice, so there is nothing to walk through.
 */
export const CROKPIT_LOCKED_HELP: HelpBody = {
  version: 1,
  purpose: "CROKPIT is for the owner only. Nothing here is open to your sign-in; your other modules work as usual.",
  greeting: "CROKPIT is for the owner only, so there's nothing to show you here.",
  noob: { steps: [] },
  novice: { tips: [] },
  expert: { tips: [] },
};

/** The help for a screen (and CROKPIT pane), with the key used for per-screen memory. */
export function helpFor(screenId: string, pane?: string | null): { key: string; body: HelpBody } | null {
  const entry = SCREEN_HELP[screenId];
  if (!entry) return null;
  if (entry.panes && pane && entry.panes[pane]) return { key: `${screenId}:${pane}`, body: entry.panes[pane] };
  return { key: screenId, body: entry };
}
