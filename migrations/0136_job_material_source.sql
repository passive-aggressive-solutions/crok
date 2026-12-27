-- Where a job-material line came from when it was not copied off the estimate.
-- Empty means the person typed it (Source = Manual). A catalog pick stores that catalog's name.
-- Estimate copies stay empty here and still show as Est line N.
alter table job_materials add column if not exists source_catalog text not null default '';
