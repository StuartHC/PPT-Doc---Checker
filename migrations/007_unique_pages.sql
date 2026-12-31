delete from pages p
where p.id in (
  select id from (
    select id,
           row_number() over (
             partition by document_id, page_number
             order by case when read_status = 'read' then 0 when read_status = 'error' then 2 else 1 end,
                      read_attempt desc,
                      id desc
           ) as rank
    from pages
  ) ranked
  where rank > 1
);

create unique index if not exists pages_document_page_uidx on pages (document_id, page_number);

