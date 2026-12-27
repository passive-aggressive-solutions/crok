-- Modalix receipt reads beside the 4090 (see src/lib/receipt-rules.ts, MODALIX_RECEIPTS).
--   modalix_read : JSON of the Modalix read (facts, confidence, pass, why, ms, raw text)
--   modalix_state: '' | read | error (shadow) | claimed | passed | kept (live)
--   modalix_tries: times the Modalix peeked or claimed this receipt (capped)
--   read_errors  : 4090 read errors; at the cap the receipt goes to a person instead of the queue
alter table documents add column if not exists modalix_read text not null default '';
alter table documents add column if not exists modalix_state text not null default '';
alter table documents add column if not exists modalix_tries int not null default 0;
alter table documents add column if not exists read_errors int not null default 0;
