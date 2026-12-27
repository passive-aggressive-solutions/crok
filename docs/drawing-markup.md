# Drawing markup

Drawing markup lets a person mark up a drawing in the Vault viewer and send the marks to the CAD group as a change request. The CAD group reviews them, and an approved set can produce the next revision. The foundation (tables, switch, audit trail) and the viewer screens are in. Review screens and applying approved marks to a new revision come later.

## The switch

Vault settings has **Drawing markup**. It is off for every company until a person who can edit Vault settings turns it on, with the usual step-up for a settings change. While it is off, and while Engineering is closed, every markup call answers like an unknown path (404). A company that has never saved Vault settings is off.

## What is stored

Three tables, all per company, all with row security forced (the table owner is held to it too):

- `drawing_markup_requests`: one change request on one drawing. It records the revision it was made against and that file's hash, so a later change to the drawing can be detected.
- `drawing_markup_marks`: the marks of a request. Each has a kind (change text, delete, move, note, cloud, freehand), the DXF entity handle it points to, a fingerprint of that entity, its geometry in drawing coordinates, and how it can be applied (auto, assisted, manual). Freehand is always manual. A request holds at most 500 marks.
- `drawing_markup_comments`: review comments on a request or on one mark.

A mark never changes the drawing file. The drawing stays as it was until a later change applies approved marks as a new revision.

## In the viewer

When the switch is on and the person can view drawings, a DXF preview has a **Markup** button. Turning it on opens (or resumes) that person's private draft for the newest revision of the drawing. Older revisions are view only.

Tools: **Pan**, **Select**, **Change text**, **Delete**, **Note**, and **Cloud**. Each kind of mark has its own shape, line style, badge letter, and printed label, so no mark depends on color:

| Mark | Shape | Line | Badge |
| --- | --- | --- | --- |
| Change text | underline with square brackets | solid | T |
| Delete | box with a cross | dashed | X |
| Note | callout box with a pointer | dotted leader | N |
| Cloud | scalloped outline | thick solid | C |

Every mark prints a label such as `#3 CHANGE TEXT to "x"`. The list under the drawing says the same in words, with how the mark can be applied and its state. A legend above the drawing names each shape. Right-click a mark to edit or remove it, or right-click the drawing to add one. The wheel and drag still pan and zoom.

Marks are stored in drawing coordinates, not screen coordinates, so they stay in place when the view moves. A mark that points at an item records that item's DXF handle and a fingerprint of it. The server checks every mark and works out for itself how it can be applied: text and delete on simple items are **auto**, a delete of a block is **assisted**, and notes, clouds, and anything else are **manual**. The screen cannot choose this.

**Submit to the CAD group** locks the draft with at least one mark and logs it. The next time the person turns Markup on they get a new draft. Only the author can change or remove marks in a draft, a submitted request cannot be changed, and a draft holds at most 500 marks. Freehand and move are not available yet.

Nothing here changes the drawing file.

## Who can do what

- Anyone with Engineering view can start a request. A draft is private to its author.
- Engineering edit and up reviews. The author never reviews or applies their own request.
- Only the author can withdraw a request, and only before it is decided. Withdrawing deletes nothing.

## Audit

Each step writes a row to the drawing activity log (`drawing_events`) with an action that starts with `markup.`: `markup.created`, `markup.submitted`, `markup.withdrawn`, and `markup.denied`. A refused attempt (no access, a drawing that is not in this company, someone else's request) is returned to the caller instead of thrown, so the transaction commits and the `markup.denied` row is kept. A thrown error would roll that row back.

## Company archive

All three tables belong to the Engineering module in the company archive registry and are exported and restored with it.

## Down path

`migrations/down/0259_drawing_markup_foundation.sql` drops the three tables and the switch column. Drawings and revisions are not touched. `crok migrate` does not run it.
