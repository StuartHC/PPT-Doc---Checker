alter table pages add column if not exists attempt_log jsonb not null default '[]'::jsonb;
