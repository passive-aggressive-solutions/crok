-- Per-member flags from an estimating assembly tab.
-- customer_supplied parts stay on the assembly but are not material cost.
-- group_label is the line block (Block 1, Block 2, ...).

alter table assembly_members add column if not exists customer_supplied boolean not null default false;
alter table assembly_members add column if not exists group_label text not null default '';

alter table assembly_members drop constraint if exists assembly_members_group_label_chk;
alter table assembly_members add constraint assembly_members_group_label_chk
  check (char_length(group_label) <= 40);
