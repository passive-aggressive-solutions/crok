-- Estimating workbook: price date on a list, when a part's price last moved,
-- and install hours staged with the price row so the midnight cutover can write them.
-- 0145. 0146-0149 continue this import. Nothing here runs from a request.

alter table price_lists add column if not exists price_date date;
alter table price_lists add column if not exists import_batch_id bigint;

alter table price_list_rows add column if not exists labor_hours double precision;

alter table parts add column if not exists price_updated_at timestamptz;
alter table parts add column if not exists labor_hours double precision not null default 0;

alter table parts drop constraint if exists parts_labor_hours_chk;
alter table parts add constraint parts_labor_hours_chk check (labor_hours >= 0);
