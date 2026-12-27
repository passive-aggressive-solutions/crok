-- Where an accounting import came from, copied onto the rows it committed.
-- Null means the row was not written by an import. A future Local AI prompt
-- must skip rows whose source_format is xero (see isAiExcluded).

alter table acct_accounts add column if not exists source_format text;
alter table acct_vendors add column if not exists source_format text;
alter table acct_customers add column if not exists source_format text;
alter table acct_bills add column if not exists source_format text;
alter table acct_invoices add column if not exists source_format text;
alter table acct_journal add column if not exists source_format text;
alter table acct_journal_lines add column if not exists source_format text;

-- backfill import source_format where the batch id is still on the journal
update acct_journal j
set source_format = lower(b.source_format)
from acct_import_batches b
where j.source_format is null
  and j.shop_id = b.shop_id
  and j.source_type = 'opening'
  and j.source_id = 'import:' || b.id::text
  and lower(b.source_format) in ('crok', 'qbo', 'qbd', 'xero', 'sage', 'freshbooks', 'wave');

update acct_journal_lines l
set source_format = j.source_format
from acct_journal j
where l.journal_id = j.id
  and l.source_format is null
  and j.source_format is not null
  and j.source_type = 'opening'
  and j.source_id like 'import:%';

alter table acct_accounts drop constraint if exists acct_accounts_source_format_chk;
alter table acct_accounts add constraint acct_accounts_source_format_chk
  check (source_format is null or source_format in ('crok', 'qbo', 'qbd', 'xero', 'sage', 'freshbooks', 'wave'));

alter table acct_vendors drop constraint if exists acct_vendors_source_format_chk;
alter table acct_vendors add constraint acct_vendors_source_format_chk
  check (source_format is null or source_format in ('crok', 'qbo', 'qbd', 'xero', 'sage', 'freshbooks', 'wave'));

alter table acct_customers drop constraint if exists acct_customers_source_format_chk;
alter table acct_customers add constraint acct_customers_source_format_chk
  check (source_format is null or source_format in ('crok', 'qbo', 'qbd', 'xero', 'sage', 'freshbooks', 'wave'));

alter table acct_bills drop constraint if exists acct_bills_source_format_chk;
alter table acct_bills add constraint acct_bills_source_format_chk
  check (source_format is null or source_format in ('crok', 'qbo', 'qbd', 'xero', 'sage', 'freshbooks', 'wave'));

alter table acct_invoices drop constraint if exists acct_invoices_source_format_chk;
alter table acct_invoices add constraint acct_invoices_source_format_chk
  check (source_format is null or source_format in ('crok', 'qbo', 'qbd', 'xero', 'sage', 'freshbooks', 'wave'));

alter table acct_journal drop constraint if exists acct_journal_source_format_chk;
alter table acct_journal add constraint acct_journal_source_format_chk
  check (source_format is null or source_format in ('crok', 'qbo', 'qbd', 'xero', 'sage', 'freshbooks', 'wave'));

alter table acct_journal_lines drop constraint if exists acct_journal_lines_source_format_chk;
alter table acct_journal_lines add constraint acct_journal_lines_source_format_chk
  check (source_format is null or source_format in ('crok', 'qbo', 'qbd', 'xero', 'sage', 'freshbooks', 'wave'));
