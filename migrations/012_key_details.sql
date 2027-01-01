alter table checks add column if not exists key_details jsonb;
alter table checks add column if not exists read_other_papers boolean not null default false;
