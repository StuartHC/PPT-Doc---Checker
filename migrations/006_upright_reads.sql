alter table pages add column if not exists image_upright bytea;
alter table pages add column if not exists read_phase text;
alter table pages add column if not exists reader_calls integer not null default 0;
alter table pages add column if not exists spread boolean not null default false;
alter table pages add column if not exists first_json jsonb;
alter table pages add column if not exists second_json jsonb;
alter table pages add column if not exists third_json jsonb;

alter table checks add column if not exists reader_calls integer not null default 0;

create table if not exists eye_confirmations (
  id text primary key,
  check_id text not null references checks(id) on delete cascade,
  document_id text not null,
  field_path text not null,
  field text not null,
  paper text not null,
  value text not null,
  confirmed_by text not null,
  confirmed_at timestamptz not null default now()
);

create index if not exists eye_confirmations_check_idx on eye_confirmations (check_id);
