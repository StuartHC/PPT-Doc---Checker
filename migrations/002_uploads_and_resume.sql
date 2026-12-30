alter table documents add column if not exists content_sha256 text;
alter table documents add column if not exists page_count integer;

alter table pages add column if not exists read_started_at timestamptz;
alter table pages add column if not exists read_attempt integer not null default 0;
alter table pages add column if not exists read_rotation integer not null default 0;

create table if not exists upload_sessions (
  id text primary key,
  check_id text not null references checks(id) on delete cascade,
  role text not null,
  filename text not null,
  mime text not null,
  byte_size integer not null,
  chunk_size integer not null,
  chunk_count integer not null,
  content_sha256 text,
  replace_existing boolean not null default false,
  status text not null default 'open',
  created_at timestamptz not null default now()
);

create table if not exists upload_chunks (
  session_id text not null references upload_sessions(id) on delete cascade,
  chunk_index integer not null,
  content bytea not null,
  primary key (session_id, chunk_index)
);

create index if not exists upload_sessions_check_idx on upload_sessions (check_id);
create index if not exists documents_hash_idx on documents (check_id, role, content_sha256);
