alter table checks add column if not exists approved_at timestamptz;
alter table checks add column if not exists approved_by text;

create table if not exists compliance_rules (
  id text primary key,
  destination text not null,
  title text not null,
  source text not null,
  source_url text,
  effective_date text,
  last_verified text,
  version text not null,
  applicability text not null,
  verified boolean not null default false
);

insert into compliance_rules (id, destination, title, source, source_url, effective_date, last_verified, version, applicability, verified)
values
  ('uae-rabies-valid', 'AE', 'Rabies vaccination must be valid on the departure date', 'Existing checker rule. Official source not yet verified.', null, null, null, 'checker-1', 'Dogs and cats travelling to the UAE, using the rule already in this checker.', false),
  ('uae-parasite-14', 'AE', 'Parasite treatment must fall within the 14 days before departure', 'Existing checker rule. Official source not yet verified.', null, null, null, 'checker-1', 'Dogs and cats travelling to the UAE, using the rule already in this checker.', false),
  ('uae-vaccines', 'AE', 'UAE dog and cat vaccine list already used by the checker', 'Existing checker rule. Official source not yet verified.', null, null, null, 'checker-1', 'Dogs and cats travelling to the UAE, using the rule already in this checker.', false)
on conflict (id) do nothing;
