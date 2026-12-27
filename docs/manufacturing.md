# Manufacturing

CROK keeps the shop floor as four modules. Each module has its own switch. Live and beta open the desk. Planned, hidden, and in progress leave it closed. A closed desk answers like a page that is not there: status 404, body `not_found`. The body does not name the module. Sign-in is still required. A person who is signed out never reaches the desk.

The four modules do not call each other. A later phase connects them by events. Work orders are stored. Kit lines are stored. This desk does not move stock, write a purchase order, or post a bin.

## Manufacture

Registry id `manufacture`. Route `/manufacture`. The built-in status is planned, so the desk stays closed until the company sets the module to live or beta.

The desk is a tree. Floor has two roots, UL and General. Quality has one root, NCR. The roots are placeholders. Right-click a folder for the menu. The menu lists only the actions the person's level allows.

Work orders are stored on this desk. They are generated as needed, not one row per shell. One shell may hold several disciplines, such as mechanical, electrical, environmental, and controls. Each work order carries one discipline. The work orders for a shell sit together under that job and that shell. A stock order has no job. A planning order from a published contract review cannot be released until the job exists. Release locks UL or General and takes the next number from that pool. Release approval is off unless an admin sets it, with an optional dollar threshold. Kits for bidding stay in Estimate.

## Purchasing

Purchasing stays the existing module. Its id is `material`. Its route is `/purchasing`. Purchasing still fulfills a purchase order the project manager already approved. It does not approve. A request that came from a work-order shortage names that work order and job. A stock work order has no job, so an owner or admin approves it. Receiving and Shipping are not switches on Purchasing. Each has its own module and its own switch.

## Receiving

Registry id `receiving`. Route `/receiving`. Built-in status planned. Its switch is separate from Purchasing and from Shipping.

The desk is a tree with three tabs: Incoming, Inventory, and Ledger. Incoming folders are Purchase order, Blind, Customer supplied, and Return. A purchase-order receipt uses the purchasing material id and also writes `purchase_receipt_lines`, so the order quantity on Purchasing stays in step. It does not approve the order. A blind receipt has no purchase order. Customer-supplied material names the customer and does not write a purchase order. A return is goods coming back.

Inspection is pass or hold. Hold opens a nonconformance and keeps the line out of on-hand. Put away posts one ledger row into a location and a bin. On-hand is the sum of ledger rows for that item, location, and bin. A move takes quantity from one bin to another. An adjustment, including a cycle count, waits on Approvals. The person who asked does not approve it. Importing opening balances, and deleting ledger rows, asks for the passkey step-up. The ledger does not update a row in place.

Migration `0254` stores the locations, the bins, the receipts, and the ledger. `0253` is notices. `0246` stays unused. `0156` is reserved. `0178` is unused. This migration can post a purchasing receipt line. The Purchasing desk's own receive path is unchanged.

## Shipping

Registry id `shipping`. Route `/shipping`. Built-in status planned. Its switch is separate from Receiving and from Manufacture. The desk is a tree. Outgoing holds Draft, Packed, Shipped, Delivered, and Cancelled. A shipment starts from a completed work order, from a job (one or more of that job's completed work orders), or on its own with no job. Lines pick from stock when Receiving is open. Shipping a line posts a stock-out on the ledger from one location and bin. On-hand is still the ledger sum. A bin that would go negative is refused unless an admin records an override, and that override asks for the passkey. When Receiving is off, the lines stay descriptions and nothing is posted. When Manufacture is off, ad hoc and job shipments still work. A work order is not offered until Manufacture is open.

Pack, then ship, then delivered. Cancel is only before it ships, and the row is kept. A carrier, a service, and more than one tracking number can sit on the shipment. Ship-to is the job site, a customer address, or free text. Packages carry weight and size. The packing list and the bill of lading print from the shipment. A proof photo is stored after the shipment ships. The file is scanned first. The bytes have no expiry.

When the shipment ships, the work orders on it move from complete to shipped. The same change writes `shipment.shipped` on the manufacturing outbox, with a link back to the shipment. Delivered writes `shipment.delivered`. A Manufacturing Manager starts with every event. A Shipping role starts with the shipment events. The job's project manager receives that job's shipment events. Migration `0273` stores the shipments. `0246` stays unused. `0156` is reserved. `0178` is unused.

## Launch order

Manufacture core opens first. Receiving opens next. Shipping opens last. Each one is set to beta on its own switch. Opening one does not open the others. This phase leaves all three planned.

## Supply loop

A shortage becomes a purchase request. One request can cover several shortages, grouped by vendor when a vendor is known. A second submit for the same open shortage reuses that request. The request uses the existing purchase approval. The job's project manager approves. A stock work order has no job, so an owner or admin approves. Purchasing places the order. It does not approve. Receiving records the receipt, the inspection, and the put-away into a bin. When stock covers the purchased lines, a notice points at the work order Pick tab. The stock ledger then shows on-hand and moves. If Purchasing is off, the shortage list and a CSV export stay, and the request button does not. If Receiving is off, Purchasing's own receipt still clears the shortage. A cycle count asks Approvals before it corrects a bin. A kit pick posts the pull from a bin when Receiving is open. Shipping then posts the stock-out. Each step belongs to one module. Migration `0257` stores the link. `0255` and `0256` are unused here. `0156` is reserved. `0178` is unused.

Migration `0261` forces row security on the shortage link and on the Receiving and stock tables from `0254`. Every desk path sets `crok.shop_id` for its transaction: Purchasing, job material and purchase requests, Approvals, the Manufacturing and Receiving desks (`inShopTransaction` takes the shop), and the worker late-PO sweep, which lists shops with a late order and reads each shop in its own transaction. A read with no shop set returns no rows, and a write for another shop is refused.

## Build loop

A published contract review creates one planning work order per discipline that Manufacturing resources actually use, when Manufacturing resources or Manufacturing schedule is feasible. If none are named, it creates one other order. Publishing again does not duplicate a discipline that already has a planning order. More orders can still be added under the job and the shell, one discipline each. Release locks UL or General. A traveler prints the steps, the kit, and the sign-off boxes. Time can be booked on a step. A serial and a label are later. The job is not notified yet. A released work order still requires the job to exist, except a stock order.

## Kit and handoff

Send to manufacturing copies kit lines onto work orders. The lines can come from the job's material, from the estimate, or from an estimate-builder shell. A won or accepted estimate opens real work orders on the job. A draft estimate opens planning work orders. One shell can hold several work orders, one discipline each: mechanical, electrical, environmental, and controls. Dropping a shell on a work order copies the lines for that work order's discipline.

Each kit line keeps the purchasing material id when the line came from the job. Shortage compares the kit quantity with purchase receipts for that material id, a receipt posted against the shortage link, and stock on hand. The highest of those counts. A line with none of them is short the full quantity. Pick records a pull. When Receiving is open and the line names a stock item, the pull posts from a bin on the ledger. The bin can be chosen. The default is the suggested bin, the one with the most on hand, or the bin already on the line. When Receiving is off, the pull is recorded and the ledger is left alone. The stock ledger still lives on Receiving.

Delete kit, and any send or shell drop that copies lines, asks for the passkey step-up. Removing one line from its row does not. Migration `0248` stores the lines. `0246` stays unused. `0156` is reserved. `0178` is unused.

## Quality loop

Quality is a tab on Manufacture. QC templates are reusable checklists. The first one seeded for a shop is a UL 508A final inspection, and it is required on a UL work order. A check can sit on the work order or on a routing step. The result is pass, fail, or N/A, with a note, the inspector, the time, and a photo or file. The file uses the same size, quantity, and virus scan as the other uploads.

A failed check can raise a nonconformance. A report can also be opened on its own. The disposition is use as is, rework, repair, scrap, or return to vendor. Follow-up visits are logged. Close-out waits for a sign-off on Approvals. Importing templates or reports, and deleting more than one, asks for the passkey step-up. Deleting one does not.

Migration `0251` stores the templates, the checks, the files, and the reports. `0246` stays unused. `0156` is reserved. `0178` is unused. This migration does not change time or payroll.

## Contract review

Manufacturing reads the contract review after it is published. Three labels on that form are manufacturing words. The stored keys do not change, so a review already saved is still the same row.

| What the form shows | Stored key |
| --- | --- |
| Manufacturing resources | `shop` |
| Manufacturing schedule | `shop_schedule` |
| Manufacturing estimated date | `shop_est_on` |

Those answers feed planning for work orders. They do not release a work order by themselves. Release still waits until the job exists, except a stock order. Work-order release approval is off unless an admin turns it on. An optional dollar threshold waits only at or above that amount. With approval on and no threshold, every release waits. The person who created the order does not approve it.

## UL and General

Each work order is UL or General. It is not both. The choice locks at release and does not move to the other root after that.

A company may run more than one UL program. The first program is UL 508A. Others can be added later. A component used on a UL work order needs a component approval for that program. An SCCR worksheet belongs on that work order. Label stock used for a UL mark is controlled stock. One serial is issued to one unit. A voided serial or label is kept. Importing a label roll asks for the passkey step-up before the roll is accepted.

A person who may sign a UL record carries a UL authorized flag. Only a Manufacturing Manager sets that flag. The flag is not a role by itself. Only a person with the flag can sign a UL step. An admin who is not a Manufacturing Manager cannot set the flag.

CROK keeps the shop's records: the work order, the program, the approvals, the worksheet, the voids, and the serials. CROK does not certify the product. A certification decision stays with the authority that issued the mark.

## Notices

The desk bell and an opt-in browser notice cover ordinary manufacturing events. Email is only for an approval, a hold, or a late item. The outbox row is written in the same transaction as the shop-floor change. A worker sweep delivers it, and it can be repeated without sending a second copy. A Manufacturing Manager starts with every event. The bell is always on for an event a person keeps. Browser notices stay off until that person turns them on under Me, Settings, Notifications.

A release that is waiting, and a nonconformance close-out that is waiting, use the Approvals queue that is already there. The notice points at that queue. It does not start a second approval path.

Migration `0253` stores the outbox, the subscriptions, the bell rows, and the to-dos. `0252` is the vault blocklist. `0246` stays unused. `0156` is reserved. `0178` is unused.

## Routing and time

Routing templates are reusable. Each template belongs to one discipline: mechanical, electrical, environmental, or controls. Copying a template writes the steps onto that work order. The traveler prints those steps, a kit summary, and a sign-off box for the operator, the date, and QC.

A time entry can name a work order and a routing step. `time_segments.work_order_id` and `time_segments.routing_step_id` are nullable. Existing punches stay null. The week totals, overtime, and the weekend rule do not read those columns. Weekend hours stay straight time until the week passes 40, then overtime, unless an owner or admin turns Weekend OT on. The time screen still starts with the job, then the category and cost code, then the start time. The work order step is an extra pick, and only when Manufacture is open.

Importing templates, and deleting more than one, asks for the passkey step-up. Deleting one template from its row does not. Migration `0249` stores the templates, the copied steps, and the two time columns. `0246` stays unused. `0156` is reserved. `0178` is unused.

## UL program

Migration `0250` stores the programs, the component approvals, the SCCR worksheet, the sign-offs, and the label stock. The first program seeded for a shop is UL 508A. More programs can be added on the UL tab. A UL work order is tied to one active program before release.

Release and the move to complete (shipped-ready) stay blocked until every kit part is an approved component for that program, the SCCR worksheet has a result, each required sign-off was made by a UL-authorized person, and required QC is recorded. A required pass needs a UL-authorized inspector when that template says so. N/A closes that line. The blocked reasons are listed on the work order and on the SCCR tab.

Label serials are received as a range or imported. One serial is issued to one panel on one UL work order. A void keeps the serial and the reason. Importing a range, voiding a label, and deleting more than one label ask for the passkey step-up. Deleting one unused label does not. Every receive, issue, void, and delete writes an audit row that stays after the label row is removed.

`0246` stays unused. `0156` is reserved. `0178` is unused. This migration does not change time or payroll.

## What this phase leaves for later

A pick that takes allocated stock to Shipping. Shipping still does not tell the job the goods left. Notices are stored, including received, inspection hold, put-away, and stock adjusted.

## Demo data and the closed-loop check

The synthetic Manufacturing demo lives in `src/lib/manufacturing/demo-seed.ts`. It writes one shop's worth of invented records: a contract review that planned electrical and controls orders before the job existed, the job those planning orders attach to, a UL panel carried through release, routing, QC, completion, shipping, and delivery, a General controls order with a failed check and a nonconformance waiting on Approvals, a stock order with no job, stockroom bins with put-away stock, and a draft shipment. Every name is invented. It never changes module switches, roles, or grants, and it stays in the shop it is given.

A second run on the same shop writes nothing. Load it on a development database only:

```
CROK_ALLOW_SAMPLE_SEED=1 node --experimental-strip-types scripts/seed-mfg-demo.mjs --shop <shop id>
```

Production and staging refuse, the same as the sample company seed.

`src/lib/manufacturing/m12-e2e.test.ts` walks the closed loop: Contract Review, planning work orders by discipline, the job opening later, release, shortage, purchase request, approval, purchase order, Receiving into a bin, kit pick, traveler and booked time, QC and nonconformance, UL sign-off (an unauthorized person is refused), complete, ship, deliver, and the notices that follow.

Two joins were fixed along the way. A planning order from a published contract review now takes the job once a job is opened from that estimate, so it can be released. A purchase-order receipt for a shortage order now stores its stock item by part number, because the shortage link id is not a job material id.
