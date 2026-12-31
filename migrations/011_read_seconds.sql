alter table pages add column if not exists read_seconds numeric;
alter table pages add column if not exists orient_done boolean not null default false;
