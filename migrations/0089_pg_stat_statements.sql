-- Slow-query stats. The library has to be in shared_preload_libraries before
-- CREATE EXTENSION succeeds. `crok db tune` writes that setting and does not
-- restart Postgres. Until the operator restarts, this must not fail the deploy.
-- `crok migrate` runs the same statement again on every deploy (see
-- scripts/migrate.mjs) so the extension appears after that restart without a
-- new migration file.

do $$
begin
  create extension if not exists pg_stat_statements;
exception
  when others then
    raise notice 'pg_stat_statements not created yet (%). Preload it with crok db tune, restart Postgres, then crok migrate.', sqlerrm;
end
$$;
