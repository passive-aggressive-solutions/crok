-- Owner approvals for merges and deploys (Diagnostics > Deploys > Approvals).
-- owner_merge_approvals: one row per approval of one pull request at one exact head commit.
--   CROK posts the commit status crok/owner-approval for that commit to Forgejo. A new push makes a new
--   head commit with no status, so the old approval no longer counts. Branch protection on main can then
--   require that status (ops/owner-gates/README.md). Nothing here merges.
-- owner_deploy_approvals: one row per approval of one exact commit for staging or production.
--   With CROK_DEPLOY_APPROVAL_REQUIRED on, crok update on production refuses a package whose commit has no
--   staging approval, no healthy staging check, or no unused production approval
--   (scripts/deploy-approval-check.mjs). A production approval is spent by the deploy it allowed.
-- Every approval spends a step-up grant (merge.approve or deploy.approve) and stores the method used.
--
-- Additive only: two new install-wide tables. No existing table or row changes. Rows never expire.
-- Row security is forced with the install policy (crok.install_scope = 'on'), like pipeline_stage_events.
--
-- Down path: migrations/down/0280_owner_gates.sql. crok migrate does not run it.
-- Low risk: nothing reads these tables until the Approvals tab is used or the deploy flag is turned on.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists owner_merge_approvals (
  id bigserial primary key,
  pr_number integer not null,
  head_sha text not null,
  approver_user_id text not null,
  approver_email text not null default '',
  method text not null,
  approved_at timestamptz not null default now(),
  status_posted boolean not null default false,
  status_note text not null default '',
  revoked_at timestamptz,
  constraint owner_merge_approvals_pr_chk check (pr_number > 0),
  constraint owner_merge_approvals_sha_chk check (head_sha ~ '^[0-9a-f]{40}$'),
  constraint owner_merge_approvals_method_chk check (method in ('passkey', 'email', 'totp'))
);

create index if not exists owner_merge_approvals_recent_idx on owner_merge_approvals (id desc);
create index if not exists owner_merge_approvals_pr_idx on owner_merge_approvals (pr_number, head_sha);

create table if not exists owner_deploy_approvals (
  id bigserial primary key,
  sha text not null,
  target text not null,
  approver_user_id text not null,
  approver_email text not null default '',
  method text not null,
  approved_at timestamptz not null default now(),
  staging_evidence text not null default '',
  used_at timestamptz,
  used_note text not null default '',
  revoked_at timestamptz,
  constraint owner_deploy_approvals_sha_chk check (sha ~ '^[0-9a-f]{40}$'),
  constraint owner_deploy_approvals_target_chk check (target in ('staging', 'production')),
  constraint owner_deploy_approvals_method_chk check (method in ('passkey', 'email', 'totp'))
);

create index if not exists owner_deploy_approvals_recent_idx on owner_deploy_approvals (id desc);
create index if not exists owner_deploy_approvals_sha_idx on owner_deploy_approvals (sha, target);

alter table owner_merge_approvals enable row level security;
alter table owner_merge_approvals force row level security;
drop policy if exists owner_merge_approvals_install on owner_merge_approvals;
create policy owner_merge_approvals_install on owner_merge_approvals
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');

alter table owner_deploy_approvals enable row level security;
alter table owner_deploy_approvals force row level security;
drop policy if exists owner_deploy_approvals_install on owner_deploy_approvals;
create policy owner_deploy_approvals_install on owner_deploy_approvals
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');
