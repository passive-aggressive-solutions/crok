# Shared controls

New modules use these pieces first. A second tree, menu, or dialog is a bug unless one of these cannot do the job. Read this with `docs/ui-save-standard.md` before adding a control.

The pieces live in `src/components/ui/`. The keyboard and filter rules live beside them in `src/lib/ui/`.

## Tree

`Tree` in `src/components/ui/tree.tsx`. Use it for folders and the rows inside them.

| Prop | What it does |
| --- | --- |
| `label` | Accessible name of the tree. |
| `roots`, `loose` | Folders, and leaves that have no folder. |
| `leafId`, `leafLabel` | Identity and accessible name of a leaf. |
| `renderLeaf` | The columns on a leaf. The tree draws the folder, the indent, and the … button. |
| `query`, `leafText` | Hide leaves that do not match. A folder with nothing left is dropped. A blank query keeps empty folders. |
| `onActivateLeaf` | Enter on a leaf. |
| `onFolderMenu`, `onLeafMenu` | Right-click, the context-menu key, Shift+F10, and the … button. Leave these off when the row has no menu. |
| `empty` | The line when the filter matches nothing. |
| `folderMoreTestId`, `leafMoreTestId` | Test ids for the … buttons. |

Arrow keys move. Right opens a closed folder, then steps into it. Left closes an open folder, then moves to the parent. Build the folders with `buildFolderTree` in `src/lib/ui/tree.ts` when the source is a flat folder list.

## ContextMenu

`ContextMenu` in `src/components/ui/context-menu.tsx`. Use it for a menu on a row.

Items are data:

| Field | What it does |
| --- | --- |
| `id` | Stable id. |
| `label` | The words on the item. |
| `icon` | Optional icon before the label. |
| `onSelect` | Runs on click or Enter, then the menu closes. |
| `hidden` | When true, the item is left out, including from the arrow keys. |

Pass only the items the person can use, or mark the rest `hidden`. The menu does not show a disabled item for an action the person cannot take. Escape and a click outside close it. Arrow keys move through the visible items. Labels stay on one line and the menu sizes to the longest label. It opens from the pointer. If it would pass the right edge it opens to the left. If it would pass the bottom it opens upward. It stays 8px inside the viewport. A menu taller than the viewport scrolls inside itself.

`menuRowHandlers` wires right-click, the context-menu key, and Shift+F10. The … button is on `Tree`. A row that is not a tree calls `menuRowHandlers` and renders its own … button with `menuPointFromButton`.

The file browser and the estimate builder still use their own menus. Those menus show disabled items, shortcut hints, and builder dialogs. Leave them until a change there is only a swap onto this menu.

## CrokFilePicker

`src/components/crok-file-picker.tsx`. The one Open / Save as / Save a copy window: My files, Jobs (job view to open,
job edit to save) and Recent on the left, files on the right. Props: `mode`, `kind` (sets the extension), `userId`,
`defaultName`, `onOpen(file)`, `onSave(dest, copy)`, `onClose`. A thrown error shows in the window. See `docs/office-apps.md`.

## Dialog and Popover

`Dialog` and `Popover` in `src/components/ui/dialog.tsx`.

`Dialog` is a modal in the center of the viewport. Use it for a confirm, a step-up, or a short edit that should hold the keyboard. `StepConfirm` and `StepUpButton` already use it. A new step-up flow uses `StepUpButton` or `Dialog`, then `MajorStepUp` inside.

`Popover` is the same panel anchored at a point. Use it for a small edit that should stay next to the row that opened it.

| Prop | What it does |
| --- | --- |
| `label` | Accessible name. |
| `onClose` | Escape, and a click on the backdrop (Dialog) or outside the panel (Popover). |
| `children` | The panel contents. |
| `x`, `y` | Popover only. The point to sit near. |

The panel sizes to its content. Width stops at 24rem. Height stops at 40rem, and inside the viewport. The page behind a dialog does not scroll. The panel is the only scroller, and only after it hits the cap. Tab stays inside. Focus moves to the first control, and returns to the control that opened the panel when it closes.

## Layout

- Size a field to its content (`w-fit`). A short name does not stretch across the panel.
- Put extra sections on tabs. The screen still fits.
- One scroller. A dialog is not inside a scrolling page, and a list inside a dialog does not add a second scroller.
- Keep the next click near the last one. The … button sits on the row. A confirm sits in the dialog that just opened, not at the far edge of the page.
