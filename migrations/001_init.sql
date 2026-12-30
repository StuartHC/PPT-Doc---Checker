create table if not exists checks (
  id text primary key,
  stage text not null,
  title text not null,
  destination text not null,
  status text not null,
  outcome text,
  created_by_sub text not null,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  result_json jsonb
);

create table if not exists documents (
  id text primary key,
  check_id text not null references checks(id) on delete cascade,
  role text not null,
  filename text not null,
  mime text not null,
  byte_size integer not null,
  content bytea not null,
  read_status text not null default 'pending',
  extraction_json jsonb,
  error text,
  created_at timestamptz not null default now()
);

create table if not exists pages (
  id text primary key,
  document_id text not null references documents(id) on delete cascade,
  check_id text not null references checks(id) on delete cascade,
  page_number integer not null,
  image_jpeg bytea not null,
  width integer not null,
  height integer not null,
  text_layer text,
  read_status text not null default 'pending',
  extraction_json jsonb,
  error text
);

create table if not exists corrections (
  id text primary key,
  check_id text not null references checks(id) on delete cascade,
  document_id text not null,
  field_path text not null,
  value text not null,
  created_by_name text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists checks_stage_updated_idx on checks (stage, updated_at desc);
create index if not exists documents_check_idx on documents (check_id);
create index if not exists pages_document_idx on pages (document_id, page_number);
create index if not exists corrections_check_idx on corrections (check_id);
