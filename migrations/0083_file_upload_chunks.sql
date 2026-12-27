-- Piecewise uploads for receipts and shelf files that do not fit in one request.
-- Same idea as bid_uploads: each piece stays small enough for a Vercel function body.
create table if not exists file_upload_sessions (
  id text primary key,
  user_id text not null,
  kind text not null,
  ref text not null default '',
  filename text not null,
  content_type text not null default '',
  total_chunks int not null,
  created_at timestamptz not null default now()
);

create table if not exists file_upload_chunks (
  upload_id text not null,
  seq int not null,
  data bytea not null,
  primary key (upload_id, seq)
);

create index if not exists file_upload_sessions_created_idx on file_upload_sessions (created_at);
