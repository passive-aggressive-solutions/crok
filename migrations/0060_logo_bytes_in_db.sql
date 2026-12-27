-- Logo image bytes move into Postgres. The Vercel app filesystem (/var/task) is read-only,
-- so uploads that wrote to data/accreditation or data/logos failed with ENOENT on mkdir.
-- Additive and idempotent; nothing is dropped. Older rows keep storage_key as a fallback.
do $$
begin
  if to_regclass('accreditation_logos') is not null then
    alter table accreditation_logos add column if not exists data bytea;
    alter table accreditation_logos alter column storage_key drop not null;
  end if;
  if to_regclass('print_logos') is not null then
    alter table print_logos add column if not exists data bytea;
  end if;
end $$;
