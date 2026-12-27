-- Each time a week or receipt is sent, it gets a new submit_seq. Resubmit clears the last
-- approve or reject and bumps the sequence, so an Approve that was already on the way
-- cannot land on the new submission.

alter table time_weeks add column if not exists submit_seq int not null default 1;
alter table expense_items add column if not exists submit_seq int not null default 1;
alter table account_items add column if not exists submit_seq int not null default 1;
