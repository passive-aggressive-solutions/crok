-- The helper's stored default is the GPU gateway (value ollama).
-- Modalix stays a legal value when an owner selects it and HELPER_LLM_URL is set.
-- 0156 is reserved. 0178 is unused. This file is 0224.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table helper_settings alter column backend set default 'ollama';

-- The old default wrote modalix on every new row. Move those rows to the gateway.
-- Row security is forced, and the migrate role is not superuser, so lift it for this statement.
alter table helper_settings disable row level security;
update helper_settings set backend = 'ollama' where backend = 'modalix';
alter table helper_settings enable row level security;
alter table helper_settings force row level security;
