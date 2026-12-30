alter table pages add column if not exists deferred_id text;
alter table pages add column if not exists read_model text;
alter table pages add column if not exists read_duration_ms integer;
alter table pages add column if not exists read_http_status integer;
alter table pages add column if not exists read_error_type text;
alter table pages add column if not exists read_started_ms bigint;
