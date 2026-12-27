-- The per-section blurb the estimator writes for a printed proposal.
-- By section prints this text under the section name. A line's own
-- description stays on that line. This file does not copy or rewrite
-- any line description.
-- 0174 creates estimate_sections. A check that applies later files first
-- must not fail here. A normal apply already has the table.
-- 0156 is reserved. 0178 is unused. 0198 is the worker pulse. This is 0199.

do $$
begin
  if to_regclass('public.estimate_sections') is null then
    return;
  end if;
  alter table estimate_sections add column if not exists description text not null default '';
end $$;
