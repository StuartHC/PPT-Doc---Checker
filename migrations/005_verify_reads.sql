alter table pages add column if not exists verify_json jsonb;
alter table pages add column if not exists verify_id text;

alter table checks add column if not exists cross_verify_json jsonb;
