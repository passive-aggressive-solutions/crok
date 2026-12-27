# Office apps: Spreadsheet, Document, Presentation, PDF

The office apps are their own rows in the sidebar, in an **Apps** group above Tools:
Spreadsheet, Document, Presentation, PDF, Windows, Software, Company Map and Local AI.
There is no Apps launcher page any more. An old `/apps` link or bookmark opens Spreadsheet.
Each row still follows its own permission: a role without the screen does not see the row,
and Windows shows only for people with Windows access. A pinned Apps pins all of its rows.

## Open to a blank file

- **Spreadsheet, Document, Presentation.** One click opens a blank file straight away, in your own
  My files. It is named for the app and the time on your device, for example
  `Spreadsheet 2026-12-10 9.58 AM.xlsx`. The time uses a dot, because a file name cannot hold a colon.
- Type and it autosaves to My files. **Rename** (or double-click the tab) changes the name;
  **Save as…** names it and moves it to a My files folder or a job folder.
- A blank you never type in is not kept: closing it or leaving it removes that one blank only.
  Nothing else in CROK is removed on a timer because of this.
- Clicking the row again while an untouched blank is showing reuses it, so blanks do not pile up.
  The **New** button next to the tabs opens another blank in a new tab (up to four tabs).
- **PDF** has no blank, so a click opens the file picker.

## The CROK file picker

**Open…**, **Save as…** and **Save a copy…** in the bar above the editor all use the same picker.
It is a small window: places on the left, files on the right.

| Place | What you see |
| --- | --- |
| Recent | Files you opened from the picker in this browser (Open only). |
| My files | Your own files and folders. |
| Jobs | The jobs your role and shop can see, by year, with a find box. Open a job to see its folders. Open needs Job view; Save needs Job edit. |

The list shows only files the editor opens (`.xlsx`, `.docx`, `.pptx` or `.pdf`).
A job file checked out by someone else shows who has it and cannot be opened.

- **Open a job file.** CROK makes a working copy in My files / Office/Job copies and opens it.
  Your changes go back onto that same job file: about 20 seconds after you stop typing,
  when you press **Save to job**, and when you close the tab. The working copy is removed when
  the tab closes after the job has the changes. With Job view only, changes are not saved to the job; use Save a copy to keep them.
- **Save as to a job.** The file is stored in the job folder you picked, and the tab stays linked to it:
  later changes go back to that job file.
- **Save a copy.** Writes a copy (My files or a job folder) and keeps editing the file you had.

Every file that enters CROK storage is virus scanned first (see `docs/virus-scan.md`): job saves go
through the same scanned path as any job upload, and the working copy is scanned by the office host.
A file that is not clean is not saved.

## For developers

- Sidebar: `expandAppsModule` and `sidebarMenuGroups` in `src/lib/nav-rail.ts` turn the Apps module into one row
  per allowed Apps page. The classic rail, the phone drawer and the Mint menu all read the same list.
- Open-to-blank: `src/lib/office-direct-core.ts`, the `?new=1` / `?open=1` flag in `useOfficeRoute`
  (`src/components/office-keep.tsx`), handled in `src/components/office-desk.tsx`.
- Picker: `CrokFilePicker` in `src/components/crok-file-picker.tsx` (pure rules in `src/lib/crok-file-picker-core.ts`).
  Other modules can reuse it with `mode` `open`, `save` or `copy` and their own `onOpen` / `onSave`.
- Job write-back: `saveOfficeToJobFile` (`src/lib/office-save.ts`) and `replaceJobFileFromShelf` (`src/lib/field-jobs.ts`).
- The picker sits in the CROK bar above the editor. The editor's own File menu (Download, Print) is unchanged.

## Closing the last file

Spreadsheet, Document, Presentation and PDF all use the same editor tabs (`OfficeDesk`). Closing the last
open file (File → Close in the editor, or × on the tab) saves it and goes back to the screen that was open
before the editor, instead of leaving an empty "No file" tab. With other tabs open, only that tab closes.
The prior screen is the last page outside the editors in this browser tab; with none (a deep link or a
reload on the editor) Close goes to the home, `/me`. In split view the pane keeps its own ×, so the tab
only empties there. Rules: `src/lib/office-close-return.ts`.
