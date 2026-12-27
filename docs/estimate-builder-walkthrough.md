# Estimate builder

The Builder tab on an estimate is a canvas for that estimate. Nothing here changes the price catalog. Edits stay on this estimate until you save them onto its lines.

## The frames

An **Area** holds systems. A **System** holds zones. A **Zone** groups shells that share one power zone. When the lines have no power zone, or more than one, the zone is named Zone 1.

A **Shell** is one estimate section, drawn as a fixed tile in its zone. The tiles sit in series order with a link line between shells. A tile shows the shell name, labor hours by type, AC amps, DC amps, and the material cost. Hours show to two decimals. Amps drop trailing zeros. Money shows to the cent. Load gives every shell the type Conveyor. You can change the type to General or type your own. Amps roll up to the zone only for conveyor shells. Material cost is the quantity times the unit cost of the parts inside the shell.

Parts and labor are not drawn on the canvas. Click a tile, without dragging it, to open that shell. A move past the drag threshold drags the tile instead of opening it.

Labor lives inside the shell. Load still stores it on the shell's muscle rows:

- A labor line (an hour unit in a Labor section, a labor catalog row, or a line whose name is a labor type such as engineering or startup) is labor inside the shell. Its hours are the line quantity.
- Hour buckets already stored on a material line (engineering, shop, startup, and the other labor columns) are labor inside that same shell. A part with more than one labor type shows under each of those types.

There is no muscle box on the canvas and no line from a shell to a muscle.

## The shell dialog

The dialog is titled with the shell name. It follows the Material Slicer layout: a filter, then Part #, Description, Qty, UOM, Cost, and Ext, plus an hours column for each labor type. Material Slicer stays read-only. The shell dialog can edit.

Parts and assemblies are one list. Labor is grouped by type underneath. Groups are sorted by total hours, highest first. When the same part or assembly is on more than one line, that labor group shows one row. The row's quantity and hours are the sums of those lines, and a count such as x2 marks the merge. Open the row to see each line and edit its hours. The parts list above stays one row per line. Each group shows its subtotal. The footer shows the shell totals. Those totals are the same sums as before the merge.

Edit quantity, unit cost, description, and hours. **Add part** sits above the parts. It opens the same part and assembly picker as the estimate, and **Add part** calls the same add as that estimate. The new line is stored on the estimate in this shell's section, and that same step puts the line on this shell's builder copy. Close the shell and open it again: the line is still there, once, without Load estimate lines. **Save working copy** still writes only the Builder working copy (`estimate_builder_items` and the shell's muscle rows) and does not rewrite that new line. Other estimate lines stay as they are until you use **Save to estimate**. The dialog says so. A locked or accepted estimate opens the dialog read-only.

The dialog fits the window. One region scrolls. Close is at the top right. Discard drops the unsaved edits.

## A small job: just one shell

A small job needs a shell, not a whole tree. Click **Add shell** in the top bar, next to **Add area**. The Builder makes the shell directly. If the estimate has no Area, System, or Zone yet, it makes Area 1, System 1, and Zone 1 behind the scenes. If one already exists it uses that one. With more than one zone, the new shell goes in the zone you have selected, or the first zone if none is selected. The new shell is named Shell 1, then Shell 2, and so on, and it is selected. Rename it in the panel on the right. That name becomes its estimate section when you click **Save to estimate**.

On an estimate with no shells, you do not even need to click Add shell. Drag a part onto the empty canvas, or select nothing and click **Place** beside a part. The Builder makes Shell 1 and puts the part in it.

While the board has exactly one area, one system, and one zone, the Builder draws only the shell tiles. The area, system, and zone are still there in the data. As soon as you add a second area, system, or zone, the full frames are drawn again. Links, pins, and Save to estimate work the same either way. To bring the frames back on a small job, click **Add area**.

On a locked or submitted estimate the Builder is read-only, and Add shell, Add area, and Place are hidden.

To build the full tree by hand: **Add area**, then select the area and click **Add system**, select the system and click **Add zone**, select the zone and click **Add shell**.

## Load an estimate

Open the estimate, open Builder, and click **Load estimate lines**. Confirm **Load lines**.

Load adds one block for each line the builder does not already own, in the shell for that line's estimate section. The section is the one on the line, the same grouping as By section. A cost tab such as Material does not become a shell unless the estimate has a section by that name and the line belongs to it. A line with no section goes in Unsectioned. Purchased lines stay as they are. A line with no catalog amps is stored as **99 A**. That number is a placeholder, not a measured load. A catalog part keeps the amps saved on that part.

Load again does not add a second copy. It moves lines that were sitting in the wrong shell into the section shell, and drops a shell that has nothing left in it. Estimate lines are not rewritten by that pass.

Drop a part or assembly from the list onto a shell tile to add it to that shell. The tile's hours, amps, and material cost include it. You can also click a shell tile, then click **Place** beside the part. When the board has shells but no shell is picked, a drop on empty canvas or a click on Place does not add a part, and the Builder says to drop it on a shell. When the board has no shells at all, see the small job below.

Opening the Builder does not build shells by itself, and there is no separate backfill. If the canvas already has blocks and no shells (an estimate loaded before shells existed), the same Load builds one Area, one System, Zones, and one Shell per section around those blocks, and stores labor inside each shell. It reuses the blocks. It does not add a second copy. Lines you already drew between blocks stay. A new chain is added only where a free send slot and a free receive slot remain, up to five each. Clicking Load again does not create another copy of the lines, the shells, or the labor rows.

## Links

Inside a shell, Load still chains the parts in line order. Those chains are stored with the blocks. The canvas does not draw the parts.

You can draw a shell or system link yourself: drag from the handle on the right of a tile to the handle on the left of another. Shells link to shells, and systems link to systems. Those lines are the flow.

## Drag, break, and relink

Drag a shell tile or a system. The canvas moves that tile with a transform while you drag. Other tiles stay still. A press that stays inside the drag threshold opens the shell instead.

Letting go of a shell or system uses the drop to break or redraw a flow link. If the drop is far enough from a flow neighbor (96 pixels farther than the link was), that flow link breaks. If you drop it near another shell or system that shares the same parent (the same zone for shells, the same area for systems) and it is within 72 pixels, the builder draws a flow link. The one on the left points at the one on the right. A different parent does not link. The builder asks you to change the zone or the area first. After the drop, each zone lays its shells out again as fixed tiles in series order so they do not overlap. Fit view frames those tiles.

## Save

**Save to estimate** writes the blocks onto the estimate lines and orders the sections by the shell flow. A loop in the shell flow has to be broken before that save. Quantity, price, and hour buckets on the lines come from the blocks. The catalog is left as it was.

Moving, linking, and shell fields save on their own as you change them. The shell dialog's Save working copy does not rewrite estimate lines. Save to estimate is the step that rewrites the lines in flow order.

## Clone

On the estimates list, **Clone** asks you to type YES. The word has to be exactly YES. Clone creates a new estimate with a new estimate number. The dialog says estimates cannot be deleted.

The copy includes the lines, the builder blocks, and the links between those blocks. It does not copy areas, systems, zones, shells, or muscles. Open the new estimate, open Builder, and click Load estimate lines. That builds the frames around the copied blocks.
