-- Careers resume bank, MVP step 4: contact request + relay messaging.
-- Employer (with talent search) asks a seeker to talk; seeker accepts/declines or the
-- request expires in 14 days. On accept a relay thread opens (neither side's email is
-- exposed until the seeker chooses to share contact). Seeker can block a company.
-- Accepted threads can convert into a recruit_candidate in that shop's ATS.
-- Extends talent_audit actions. Additive and idempotent.

create table if not exists talent_block (
  seeker_id text not null references seeker_user ("id") on delete cascade,
  shop_id text not null,
  created_at timestamptz not null default now(),
  primary key (seeker_id, shop_id)
);
create index if not exists talent_block_shop_idx on talent_block (shop_id);

create table if not exists talent_contact_request (
  id bigserial primary key,
  shop_id text not null,
  employee_id integer not null,
  seeker_id text not null references seeker_user ("id") on delete cascade,
  -- Optional link to an open job; free-text role/location always stored (pay range required).
  job_id integer,
  role_title text not null,
  location text not null default '',
  pay_min numeric(12,2) not null,
  pay_max numeric(12,2) not null,
  pay_period text not null default 'year' check (pay_period in ('year', 'hour')),
  message text not null,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'expired', 'withdrawn')),
  expires_at timestamptz not null default (now() + interval '14 days'),
  decided_at timestamptz,
  share_email boolean not null default false,
  share_name boolean not null default false,
  thread_id bigint,
  created_at timestamptz not null default now(),
  constraint talent_contact_pay_ok check (pay_min >= 0 and pay_max >= pay_min)
);
create index if not exists talent_contact_seeker_idx on talent_contact_request (seeker_id, status, created_at desc);
create index if not exists talent_contact_shop_idx on talent_contact_request (shop_id, status, created_at desc);
create index if not exists talent_contact_pending_exp_idx on talent_contact_request (expires_at)
  where status = 'pending';

create table if not exists talent_thread (
  id bigserial primary key,
  shop_id text not null,
  seeker_id text not null references seeker_user ("id") on delete cascade,
  request_id bigint not null unique references talent_contact_request (id) on delete cascade,
  -- Opaque token for reply+<token>@careers mail domain; never the real email of either side.
  relay_token text not null unique,
  status text not null default 'open' check (status in ('open', 'closed')),
  candidate_id integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists talent_thread_shop_idx on talent_thread (shop_id, updated_at desc);
create index if not exists talent_thread_seeker_idx on talent_thread (seeker_id, updated_at desc);

-- Wire request.thread_id after thread exists (FQ circular: set from app after insert).
do $t$ begin
  if not exists (select 1 from pg_constraint where conname = 'talent_contact_request_thread_fk') then
    alter table talent_contact_request
      add constraint talent_contact_request_thread_fk
      foreign key (thread_id) references talent_thread (id) on delete set null;
  end if;
end $t$;

create table if not exists talent_message (
  id bigserial primary key,
  thread_id bigint not null references talent_thread (id) on delete cascade,
  from_side text not null check (from_side in ('employer', 'seeker')),
  author_employee_id integer,
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists talent_message_thread_idx on talent_message (thread_id, created_at);

-- Widen talent_audit actions for contact events (same table, same retention).
do $a$ begin
  if exists (select 1 from pg_constraint where conname = 'talent_audit_action_check') then
    alter table talent_audit drop constraint talent_audit_action_check;
  end if;
end $a$;
alter table talent_audit add constraint talent_audit_action_check
  check (action in (
    'search', 'view', 'denied',
    'contact_request', 'contact_accept', 'contact_decline', 'contact_expire',
    'contact_message', 'contact_convert', 'block'
  ));
