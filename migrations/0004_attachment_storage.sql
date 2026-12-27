alter table attachments add column if not exists storage_key text;
alter table attachments alter column data drop not null;
