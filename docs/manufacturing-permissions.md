# Manufacturing permissions

Each area has four levels: none, view, edit, and admin. The level is stored the same way as every other module, on the role and on the person. None hides the area. View can look. Edit can add the record the desk is for. Admin can release, inspect, put away, ship, or void a label.

The right-click menu leaves out an item the level cannot use. The item is not shown grey. The server answers `not_found` for that action, the same answer a closed module gives. A person cannot reveal a hidden action by calling the server directly.

## Levels

| Area | Module id | None | View | Edit | Admin |
| --- | --- | --- | --- | --- | --- |
| Manufacture | manufacture | No desk | Open a folder | New work order | Release |
| Purchasing | material | No desk | See orders | Work the order | The purchasing admin tools that already exist |
| Receiving | receiving | No desk | Open a folder | New receipt | Inspect, Put away |
| Shipping | shipping | No desk | Open a folder | New shipment | Ship, Void label |

Purchasing stays module id `material` at `/purchasing`. Receiving and Shipping are separate modules with separate switches. The level names are the ones the role form already saves. This table says which menu items those levels show on the new desks, and that Purchasing edit is the level a Manufacturing Manager receives when that key was never saved.

View still includes Open. Edit includes Open and the New item. Admin includes those and the admin items. A level does not see the items above it.

## Manufacturing Manager

The shop may already have a custom role named Manufacturing Manager. CROK matches that row the same way it matches CAD Manager: the label Manufacturing Manager, the slug `manufacturing_manager`, or `manufacturing-manager`, with extra spaces ignored. CROK does not insert this role. A shop that does not have it is left without it.

When the row is already there, missing levels are filled:

- Manufacture: admin
- Receiving: admin
- Shipping: admin
- Purchasing (`material`): edit

A saved none, view, edit, or admin stays, including a saved none. People already on that role receive a missing access row at the filled level. An access row they already have is not overwritten.

Only a Manufacturing Manager sets the UL authorized flag on a person. The flag is stored. Owner, admin, and developer do not set it unless that person is also a Manufacturing Manager. Only a person with the flag can sign a UL step. Owner and developer are admin on an open module. A closed module stays closed for them too.

## Release approval

Work-order release approval is off by default. An admin may set an optional dollar threshold. With no threshold, release does not wait on a second approval. With a threshold, a work order at or above that amount waits. The threshold is not stored in this phase. The Release menu item is still admin-only when the desk is open.

## Switches

The company module status is the switch. Planned is the built-in status for Manufacture, Receiving, and Shipping. Each switch is independent. The launch order is Manufacture core, then Receiving, then Shipping, each moved to beta on its own. The role form can save a level while a module is still planned. Saving a level does not open the module.

## Closed module

Planned, hidden, and in progress are closed. The page shows Not found. The server function returns status 404 and `not_found`. Live and beta open the desk, and the level above still applies. A person at none on an open module gets the same not-found answer. The menu is empty for none, so there is nothing to click.

## Later controls that use these levels

Routing templates use the same Manufacture levels. View can open a template and print a traveler. Edit can add a template, copy it onto a work order, and delete one template. Importing templates, and deleting more than one, asks for the passkey step-up. A closed module still answers not found.

UL programs, component approvals, the SCCR worksheet, and label stock are on the Manufacture UL tab. View can open them. Edit can add a program, a component, a worksheet, and an issued label. Importing serials, voiding a label, and deleting more than one label ask for the passkey step-up. The Manufacturing Manager role, not the edit level, sets the UL authorized flag. A closed module still answers not found.

QC templates and nonconformance reports use the same Manufacture levels. View can open a template, a check, and a report. Edit can add a template, record a check, raise a report, set a disposition, and log a visit. Importing templates or reports, and deleting more than one, asks for the passkey step-up. Close-out is a sign-off on Approvals. The person who raised the report does not approve it. A closed module still answers not found.

The stock ledger is on Receiving. View sees on-hand. Edit adds a receipt, a location, a bin, a move, and an adjustment request. Admin inspects, puts away, and runs a cycle count. The adjustment and the cycle count wait on Approvals. The person who asked does not approve it. Importing balances, and deleting ledger rows, asks for the passkey step-up.

Shipping uses the same four levels. View opens a shipment and prints the packing list and the bill of lading. Edit adds a shipment, packs it, and adds lines, packages, and tracking. Admin ships, marks it delivered, and voids a label before it ships. Importing shipments, deleting more than one, and shipping or picking more than a bin has on hand ask for the passkey step-up. A voided shipment is kept. A proof file is scanned and kept with no expiry. A closed Shipping module still answers not found, even when Manufacture or Receiving is open.

Email is only for an approval, a hold, or a late item. An inspection hold is a hold. The bell and an opt-in browser notice cover the rest. A person at none does not get the manufacturing bell.
