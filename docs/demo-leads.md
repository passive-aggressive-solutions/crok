# Demo signup leads

A visitor who confirms their email on the public Try a demo page becomes a lead in the CRM, and the software owner gets one email.

## What happens

1. The form (`src/components/demo-signup.tsx`) takes name, email, password, the industry, and two optional answers: "I'd like someone to contact me" and a message of up to 1000 characters of plain text. Both are stored on `demo_signup` (`wants_contact`, `message`).
2. When the visitor opens the confirmation link, `confirmIndustryDemo` builds the private demo copy as before, then calls `recordDemoLead` (`src/lib/industry-demo/leads.ts`). That runs inside a savepoint, so a CRM problem never stops the demo from opening.
3. In the leads shop's CRM it adds, with the CRM's own tables: an account (type Prospect, named for the person, industry set), a contact with the email, a Lead-stage opportunity named "Demo signup: <industry>" with Source `Demo`, and a timeline note with the signup time, "Email confirmed: yes", the contact checkbox, and the message. A second signup by the same email adds an opportunity to the same account.
4. `demo_lead` (migration `0272_demo_leads.sql`) is the ledger: one row per signup, so a second click on the link or a retry adds nothing. It also records whether the owner was emailed.
5. After the confirmation commits, `alertDemoLeads` (`leads.server.ts`) sends the owner one plain-text system email with the details and a link to `/crm?opp=<id>`. A failed send is logged, the lead stays marked as not announced, and the next confirmation tries again. The visitor is never emailed anything beyond the confirmation they already get.

## Where it goes

- **Leads shop:** the stored setting in `demo_lead_settings` (software owner only; the CRM screen no longer shows this setting) or, when blank, the software owner's own shop: company shop `10000` when this install has it, else the owner's first active seat, else the only company shop. A demo company's private shop is never used. With no usable shop the demo still opens and no lead is made.
- **Alert address:** the setting, or the software owner's email. The software owner is whoever `shop_owner` (or `CROK_OWNER_EMAILS`) names.
- The setting lives in `demo_lead_settings` (one row, written only by the software owner).

## Who sees leads

Anyone with CRM access to the leads shop, with the same view, edit, and admin grants as the rest of the CRM. A signed-out visitor can only submit the form. The CRM shows a "Demo" tag on these opportunities, and the opportunity page has a "Reply by email" button (a `mailto:` link to the contact; CROK mail has no CRM compose yet).

## Retention

Nothing deletes a lead on a timer. The demo wipe (`wipe.ts`) deletes by the expired demo's own shop id only, so it never touches the leads shop, `demo_lead`, or `demo_signup` copies kept in the lead. Remove a lead from the CRM like any other opportunity. These are real leads (`is_demo = false`), so "Remove demo data" does not touch them either.

Down path: `migrations/down/0272_demo_leads.sql` (CRM records already made stay).
