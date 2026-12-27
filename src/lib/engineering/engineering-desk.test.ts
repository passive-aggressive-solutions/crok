import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { drawingDeskControls, drawingLockOpen } from "./roles.ts";

const desk = readFileSync(new URL("../../components/engineering-desk.tsx", import.meta.url), "utf8");

const open = {
  canChange: true,
  canIssue: true,
  actorUserId: "ada",
  checkedOutBy: null as string | null,
  lockOpen: false,
};

describe("engineering settings page", () => {
  it("keeps the register as the first tab, settings as one header tab, and no nested scroll", () => {
    assert.match(desk, />\s*Library\s*</);
    assert.doesNotMatch(desk, /engineering-tab-browse/);
    assert.doesNotMatch(desk, /<DrawingBrowser/);
    assert.match(desk, /vault-checkout-filter/);
    assert.match(desk, />\s*Compare\s*</);
    assert.match(desk, /<VaultCompareTab/);
    assert.match(desk, />\s*Settings\s*</);
    assert.doesNotMatch(desk, />\s*Drawings\s*</);
    assert.doesNotMatch(desk, />\s*Browse\s*</);
    assert.match(desk, /<VaultIcon /);
    assert.match(desk, /\{VAULT_TITLE\}/);
    assert.doesNotMatch(desk, />Engineering<\/h1>/);
    assert.match(desk, /aria-label=\{`\$\{VAULT_TITLE\} settings`\}/);
    assert.doesNotMatch(desk, /\["keep", "Keep"\]/);
    assert.match(desk, /role="tablist"/);
    assert.match(desk, /role="tablist"[^>]*flex-wrap/);
    assert.match(desk, /Find\s*<Input className="h-8 w-40 py-0 text-xs"/);
    assert.match(desk, /data-help="vault-settings"/);
    assert.match(desk, /data-help="drawing-register"/);
    assert.match(desk, /data-testid="lock-badge"/);
    assert.match(desk, /Keep/);
    assert.match(desk, /Holds/);
    assert.match(desk, /Purge/);
    assert.match(desk, /home="local"/);
    assert.match(desk, /overflow-hidden/);
    const deskRoot = desk.slice(desk.indexOf('data-testid="engineering-desk"') - 160, desk.indexOf('data-testid="engineering-desk"'));
    assert.match(deskRoot, /pl-2/);
    assert.match(deskRoot, /sm:pl-4/);
    assert.match(deskRoot, /min-w-0/);
    assert.equal(deskRoot.includes("px-3"), false);
    assert.equal(desk.includes("overflow-y-auto"), false);
    assert.equal(desk.includes("overflow-auto"), false);
    assert.match(desk, /w-fit/);
    assert.match(desk, /canSettings/);
    assert.match(desk, /DrawingImportPanel/);
    assert.match(desk, /VaultStructurePanel/);
    assert.match(desk, /TitleMapPanel/);
    assert.match(desk, /Title block/);
    assert.match(desk, /open\?\.canSettings \? <TitleMapPanel/);
    const panel = readFileSync(new URL("../../components/drawing-import.tsx", import.meta.url), "utf8");
    const form = readFileSync(new URL("../../components/drawing-title-map.tsx", import.meta.url), "utf8");
    const labels = readFileSync(new URL("./title-block-core.ts", import.meta.url), "utf8");
    assert.match(panel, /titleNote/);
    assert.match(panel, /SOURCE_LABEL/);
    assert.match(labels, /DWG properties/);
    assert.equal(panel.includes("overflow-auto"), false);
    assert.equal(panel.includes("overflow-y-auto"), false);
    assert.match(form, /data-help="drawing-title-map"/);
    assert.match(form, /StickySaveBar/);
    assert.match(form, /home="local"/);
    assert.equal(form.includes("overflow-auto"), false);
    assert.equal(form.includes("overflow-y-auto"), false);
    assert.match(desk, /canIssue/);
    assert.match(desk, /drawingDeskControls/);
    assert.match(desk, /controls\.submit \?/);
    assert.match(desk, /controls\.approve \?/);
    assert.match(desk, /controls\.issue \?/);
    assert.match(desk, /headerControls\.forceUnlock \?/);
    assert.match(desk, /action="drawing.force-unlock"/);
    assert.match(desk, /action="drawing.settings"/);
    assert.match(desk, /action="drawing.purge"/);
    assert.match(readFileSync(new URL("../dependencies/gate.ts", import.meta.url), "utf8"), /\/engineering/);
  });

  it("lets a valid structure change start step-up, and shows events without a nested scroller", () => {
    const structure = readFileSync(new URL("../../components/vault-structure.tsx", import.meta.url), "utf8");
    const step = readFileSync(new URL("../../components/step-up-button.tsx", import.meta.url), "utf8");
    assert.match(structure, /StepUpButton/);
    assert.match(structure, /useState<Tab>\("templates"\)/);
    assert.match(structure, /\["templates", "Templates"\]/);
    assert.match(structure, /\["numbers", "Numbers"\]/);
    assert.match(structure, /\["properties", "Properties"\]/);
    assert.match(structure, /\["states", "States"\]/);
    assert.doesNotMatch(structure, /\["folders", "Folders"\]/);
    assert.doesNotMatch(structure, /Add folder/);
    assert.match(structure, /Move to state/);
    assert.match(desk, />\s*Structure\s*</);
    assert.equal(structure.includes("grantId == null"), false);
    assert.equal(structure.includes("overflow-auto"), false);
    assert.equal(structure.includes("overflow-y-auto"), false);
    assert.match(step, /onGranted/);
    assert.equal(step.includes("overflow-auto"), false);
    assert.equal(desk.includes("VAULT_FILE_ACCEPT"), false);
    assert.equal(desk.includes('accept=".dwg"'), false);
    assert.match(desk, /data-testid="vault-blocked-extensions"/);
    assert.match(desk, /data-testid="drawing-events"/);
    assert.match(desk, /action="drawing.delete"/);
    assert.match(desk, /action="drawing.restore"/);
    assert.match(desk, /canView === false/);
    assert.match(desk, /searchVaultHoldTargets/);
    assert.match(desk, /Find a file or job/);
    assert.match(desk, /VaultFiles/);
    assert.match(readFileSync(new URL("../../components/vault-files.tsx", import.meta.url), "utf8"), /vault-files/);
    const vaultFiles = readFileSync(new URL("../../components/vault-files.tsx", import.meta.url), "utf8");
    const browser = readFileSync(new URL("../../components/file-browser.tsx", import.meta.url), "utf8");
    assert.match(vaultFiles, /op: "trashSelection"/);
    assert.match(vaultFiles, /op: "restoreFolder"/);
    assert.match(vaultFiles, /vaultDeletePlan/);
    assert.match(vaultFiles, /deleteBlock/);
    assert.match(vaultFiles, /deleteLines/);
    assert.match(vaultFiles, /parentId: parent/);
    assert.match(browser, /explorer-tree-blank-menu/);
    assert.match(browser, /makeFolder\(treeMenu\.node\.id\)/);
    assert.match(readFileSync(new URL("../../components/bulk-confirm.tsx", import.meta.url), "utf8"), /data-testid="delete-lines"/);
    assert.match(browser, /PaneModal/);
    assert.match(browser, /MajorStepUp/);
    assert.match(vaultFiles, /deleteStep=/);
    assert.match(vaultFiles, /action: "drawing.delete"/);
    assert.equal(vaultFiles.includes("undeletable: !admin"), false);
    assert.match(vaultFiles, /data-testid="vault-trash-folder"/);
    const tree = readFileSync(new URL("../../components/drawing-tree.tsx", import.meta.url), "utf8");
    const ui = readFileSync(new URL("../../components/ui/tree.tsx", import.meta.url), "utf8");
    const menu = readFileSync(new URL("../ui/context-menu.ts", import.meta.url), "utf8");
    assert.match(ui, /role="tree"/);
    assert.match(tree, /drawing-more/);
    assert.match(tree, /ContextMenu/);
    assert.match(menu, /ContextMenu/);
    assert.match(menu, /shiftKey/);
    assert.equal(tree.includes("overflow-auto"), false);
    assert.equal(tree.includes("overflow-y-auto"), false);
    assert.equal(ui.includes("overflow-auto"), false);
    assert.equal(ui.includes("overflow-y-auto"), false);
    assert.doesNotMatch(readFileSync(new URL("./dwg-header.ts", import.meta.url), "utf8"), /VAULT_FILE_ACCEPT/);
    assert.match(desk, /vault-loadtest-cleanup/);
    assert.match(desk, /action="drawing.loadtest-cleanup"/);
    assert.match(desk, /<StepUpButton/);
    const preview = readFileSync(new URL("../../components/drawing-preview.tsx", import.meta.url), "utf8");
    assert.match(preview, /data-testid="vault-file-card"/);
    assert.match(preview, /Download/);
  });
});

describe("drawing desk role visibility", () => {
  it("hides approve, issue, and force-unlock from an editor", () => {
    const controls = drawingDeskControls({
      ...open,
      canIssue: false,
      revisionStatus: "review",
      revisionAuthor: "bea",
    });
    assert.equal(controls.submit, false);
    assert.equal(controls.approve, false);
    assert.equal(controls.issue, false);
    assert.equal(controls.forceUnlock, false);
    assert.equal(controls.checkout, true);
  });

  it("shows submit on a draft the editor can change, and keeps approve off their own revision", () => {
    const draft = drawingDeskControls({
      ...open,
      canIssue: false,
      revisionStatus: "draft",
      revisionAuthor: "ada",
    });
    assert.equal(draft.submit, true);
    assert.equal(draft.approve, false);
    const own = drawingDeskControls({
      ...open,
      revisionStatus: "review",
      revisionAuthor: "ada",
      checkedOutBy: "bea",
      lockOpen: true,
    });
    assert.equal(own.approve, false);
    assert.equal(own.forceUnlock, true);
    const others = drawingDeskControls({
      ...open,
      revisionStatus: "approved",
      revisionAuthor: "bea",
    });
    assert.equal(others.issue, true);
    assert.equal(others.approve, false);
  });

  it("shows check-in and cancel only to the person holding the lock", () => {
    assert.equal(drawingLockOpen("ada", null), true);
    assert.equal(drawingLockOpen("ada", new Date(Date.now() - 1000).toISOString()), false);
    const mine = drawingDeskControls({
      ...open,
      canIssue: false,
      revisionStatus: "draft",
      revisionAuthor: "bea",
      checkedOutBy: "ada",
      lockOpen: true,
    });
    assert.equal(mine.checkIn, true);
    assert.equal(mine.cancelCheckout, true);
    assert.equal(mine.checkout, false);
    assert.equal(mine.forceUnlock, false);
    const look = drawingDeskControls({
      canChange: false,
      canIssue: false,
      actorUserId: "cam",
      revisionStatus: "draft",
      revisionAuthor: "bea",
      checkedOutBy: "ada",
      lockOpen: true,
    });
    assert.deepEqual(look, {
      submit: false,
      approve: false,
      issue: false,
      checkout: false,
      checkIn: false,
      cancelCheckout: false,
      forceUnlock: false,
    });
    const admin = drawingDeskControls({
      canChange: true,
      canIssue: true,
      actorUserId: "eve",
      revisionStatus: "draft",
      revisionAuthor: "bea",
      checkedOutBy: "ada",
      lockOpen: true,
    });
    assert.equal(admin.cancelCheckout, true);
    assert.equal(admin.checkIn, false);
    assert.equal(admin.forceUnlock, true);
  });
});

describe("vault library scroll frame", () => {
  it("keeps the page still and scrolls the file list and the folder tree", () => {
    const route = readFileSync(new URL("../../routes/engineering.index.tsx", import.meta.url), "utf8");
    const files = readFileSync(new URL("../../components/vault-files.tsx", import.meta.url), "utf8");
    const browser = readFileSync(new URL("../../components/file-browser.tsx", import.meta.url), "utf8");
    const css = readFileSync(new URL("../../styles.css", import.meta.url), "utf8");
    assert.match(route, /const libraryList = \(search\.tab == null \|\| search\.tab === "library"\) && search\.file == null/);
    assert.match(route, /<AppShell fill=\{libraryList\}>/);
    assert.match(route, /resetScroll: false/);
    assert.match(route, /vaultLibraryBackState/);
    assert.match(desk, /const libraryList = top === "library" && !search\.file/);
    assert.match(desk, /data-vault-library-scroll=\{libraryList \? "" : undefined\}/);
    assert.match(desk, /libraryList && "flex min-h-0 flex-1 flex-col overflow-hidden"/);
    assert.match(desk, /flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden/);
    assert.equal(desk.includes("overflow-auto"), false);
    assert.equal(desk.includes("overflow-y-auto"), false);
    assert.match(desk, /fileId \? "min-w-0" : "min-h-0 flex-1 overflow-hidden"/);
    assert.match(desk, /flex shrink-0 flex-wrap items-end gap-2/);
    assert.match(files, /scrollMemory=/);
    assert.match(files, /scrollFrame/);
    assert.match(files, /className="min-h-0 flex-1"/);
    assert.equal(files.includes("min-h-[22rem]"), false);
    assert.match(files, /className="min-h-0 flex-1 overflow-auto"/);
    const toolbar = browser.indexOf("flex shrink-0 flex-wrap items-center");
    const path = browser.indexOf('aria-label="Path"');
    const tree = browser.indexOf("overflow-y-auto");
    const list = browser.indexOf('cn("relative min-w-0 flex-1 overflow-auto", scrollFrame && "min-h-0")');
    const sticky = browser.indexOf("sticky top-0");
    const grid = browser.indexOf("grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))]");
    const status = browser.indexOf('data-testid="explorer-status"');
    assert.ok(toolbar >= 0 && path > toolbar && tree > path && list > tree && sticky > list && grid > sticky && status > grid);
    assert.match(browser.slice(path, tree), /shrink-0/);
    assert.match(browser.slice(status - 180, status), /shrink-0/);
    assert.equal(browser.split("overflow-auto").length - 1, 1);
    assert.match(browser, /scrollMemory/);
    assert.match(browser, /listRef/);
    assert.match(browser, /treeRef/);
    assert.match(css, /html\[data-crok-helper\] \.crok-shell:has\(\[data-vault-library-scroll\]\)/);
    assert.match(css, /main\.app-main-fill:has\(\[data-vault-library-scroll\]\) \{\s*overflow: hidden;/);
  });
});

describe("vault undo checkout screen", () => {
  it("puts Undo checkout on the library menus and names the holder in the admin confirm, with no MFA", () => {
    const files = readFileSync(new URL("../../components/vault-files.tsx", import.meta.url), "utf8");
    const desk = readFileSync(new URL("../../components/engineering-desk.tsx", import.meta.url), "utf8");
    const browser = readFileSync(new URL("./vault-browser.ts", import.meta.url), "utf8");
    assert.match(files, /label: "Undo checkout"/);
    assert.match(files, /data-testid="undo-checkout-confirm"/);
    assert.match(files, /checked out by \{holderName\}/);
    assert.match(files, /does not create a new revision/);
    assert.match(files, /cancelDrawingCheckout\(/);
    assert.doesNotMatch(files, /action="drawing\.force-unlock"/);
    assert.match(desk, />\s*Undo checkout\s*</);
    assert.match(desk, /data-testid="undo-checkout"/);
    assert.doesNotMatch(browser, /by: drawing\.revisionAuthor \?\?/);
    assert.match(browser, /UNKNOWN_USER/);
  });
});
