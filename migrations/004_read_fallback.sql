alter table pages add column if not exists read_effort text;
alter table pages add column if not exists read_fallback text;
alter table pages add column if not exists read_prompt_tokens integer;
alter table pages add column if not exists read_completion_tokens integer;
alter table pages add column if not exists deferred_id_b text;
alter table pages add column if not exists split_top_json jsonb;
