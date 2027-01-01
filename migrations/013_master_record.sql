alter table checks add column if not exists master_record jsonb;
alter table checks add column if not exists travel_date text;
alter table checks add column if not exists origin text;

create table if not exists audit_events (
  id text primary key,
  check_id text not null references checks(id) on delete cascade,
  kind text not null,
  field text,
  previous_value text,
  next_value text,
  reason text,
  actor_name text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists audit_events_check_idx on audit_events (check_id, created_at);
