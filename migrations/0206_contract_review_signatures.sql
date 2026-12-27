-- Signatures on a contract review. One active row per slot.
-- A voided signature stays so the next person can sign the same slot.
-- 0156 is reserved. 0178 is unused. 0205 is the contract review form. This is 0206.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists contract_review_signatures (
  id serial primary key,
  review_id int not null references contract_reviews(id) on delete cascade,
  slot text not null,
  user_id text not null,
  role_slug text not null default '',
  role_label text not null default '',
  rank integer,
  signed_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_reason text not null default '',
  constraint contract_review_signatures_slot_chk check (slot in ('sig1', 'sig2', 'external'))
);

create unique index if not exists contract_review_signatures_active_uidx
  on contract_review_signatures (review_id, slot)
  where voided_at is null;

create index if not exists contract_review_signatures_review_idx
  on contract_review_signatures (review_id);
