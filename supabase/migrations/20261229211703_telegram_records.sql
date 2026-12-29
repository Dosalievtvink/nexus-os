create role nexus_tg_records nologin noinherit nobypassrls;
grant nexus_tg_records to postgres;
grant usage,create on schema public to nexus_tg_records;
grant usage on schema nexus_tg to nexus_tg_records;
create table nexus_tg.record_key(space uuid primary key,digest bytea not null check(octet_length(digest)=32));
create table nexus_tg.record_log(space uuid,seq bigint,doc uuid,op text,primary key(space,seq));
grant select on nexus_tg.record_key to nexus_tg_records;
grant select,insert on nexus_tg.record_log to nexus_tg_records;
grant select(owner_id,workspace_id) on nexus_tg.binding to nexus_tg_records;
grant select(id,active) on public.profiles to nexus_tg_records;
grant select(id,owner_id) on public.workspaces to nexus_tg_records;
grant insert(id,workspace_id,kind) on public.entities to nexus_tg_records;
grant insert(id,workspace_id,kind,title,notes,category,folder,tags,url),select(id,workspace_id,kind,title,folder,revision),update(title,url,folder,revision) on public.directory_cards to nexus_tg_records;
create policy tg_record_profile on public.profiles for select to nexus_tg_records using(active and id=(select owner_id from nexus_tg.binding));
create policy tg_record_space on public.workspaces for select to nexus_tg_records using(id=(select workspace_id from nexus_tg.binding) and owner_id in(select id from public.profiles));
create policy tg_record_entity on public.entities for insert to nexus_tg_records with check(kind='document' and workspace_id in(select id from public.workspaces));
create policy tg_record_create on public.directory_cards for insert to nexus_tg_records with check(kind='document' and workspace_id in(select id from public.workspaces) and folder in ('Telegram/Заметки','Telegram/Адреса','Telegram/Instagram'));
create policy tg_record_read on public.directory_cards for select to nexus_tg_records using(kind='document' and workspace_id in(select id from public.workspaces) and folder in ('Telegram/Instagram','Telegram/Архив') and id in(select doc from nexus_tg.record_log where op='addinst'));
create policy tg_record_edit on public.directory_cards for update to nexus_tg_records using(kind='document' and workspace_id in(select id from public.workspaces) and folder='Telegram/Instagram' and id in(select doc from nexus_tg.record_log where op='addinst')) with check(folder in ('Telegram/Instagram','Telegram/Архив') and workspace_id in(select id from public.workspaces));
create function public.telegram_records(access_key text,op text,a text,b text,seq bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare w uuid; d uuid; list jsonb; success constant jsonb:='{"ok":true}'; bad constant jsonb:='{"error":"invalid"}';
begin
 select s.id into w from public.workspaces s join nexus_tg.record_key k on k.space=s.id where length(access_key)=64 and k.digest=sha256(convert_to(access_key,'UTF8'));
 if w is null then return null; end if;
 if seq is null or seq<1 or op is null or a is null or b is null then return bad; end if;
 if op='readinst' then
   if a !~ '^[1-9][0-9]{0,4}$' then return bad; end if;
   select coalesce(jsonb_agg(title order by title),'[]') into list from (select title from public.directory_cards where workspace_id=w and folder='Telegram/Instagram' order by title limit 26 offset (a::int-1)*25) x;
   return jsonb_build_object('ok',true,'items',list-25,'more',jsonb_array_length(list)>25);
 end if;
 if op not in ('add','addadress','addinst','updateinst','deleteinst') or length(btrim(a)) not between 1 and 3000 then return bad; end if;
 perform pg_advisory_xact_lock(hashtextextended(w::text,42));
 if exists(select 1 from nexus_tg.record_log l where l.space=w and l.seq=telegram_records.seq) then return success; end if;
 if op='addadress' and (length(a)>120 or length(btrim(b)) not between 1 and 120 or (a||b) ~ '[[:cntrl:]]') then return bad; end if;
 if op like '%inst' then
   if a !~ '^[a-z0-9_.]{1,30}$' or (op='updateinst' and b !~ '^[a-z0-9_.]{1,30}$') then return bad; end if;
   if op<>'deleteinst' and exists(select 1 from public.directory_cards where workspace_id=w and folder='Telegram/Instagram' and title='@'||(case when op='updateinst' then b else a end)) then return '{"error":"exists"}'; end if;
 end if;
 if op in ('add','addadress','addinst') then
   d:=gen_random_uuid();
   insert into public.entities(id,workspace_id,kind) values(d,w,'document');
   insert into public.directory_cards(id,workspace_id,kind,title,notes,category,folder,tags,url)
   values(d,w,'document',case op when 'add' then coalesce(nullif(left(btrim(regexp_replace(a,'[[:cntrl:]]',' ','g')),120),''),'Заметка') when 'addadress' then b else '@'||a end,
   case op when 'add' then a when 'addadress' then a else '' end,
   case op when 'add' then 'Заметка' when 'addadress' then 'Адрес' else 'Instagram' end,
   case op when 'add' then 'Telegram/Заметки' when 'addadress' then 'Telegram/Адреса' else 'Telegram/Instagram' end,
   array['telegram',op],case when op='addinst' then 'https://www.instagram.com/'||a||'/' end);
 else
   update public.directory_cards set revision=revision+1,folder=case when op='deleteinst' then 'Telegram/Архив' else folder end,
    title=case when op='updateinst' then '@'||b else title end,url='https://www.instagram.com/'||(case when op='updateinst' then b else a end)||'/'
    where workspace_id=w and folder='Telegram/Instagram' and title='@'||a returning id into d;
   if not found then return '{"error":"missing"}';end if;
 end if;
 insert into nexus_tg.record_log values(w,seq,d,op);
 return success;
end $$;
revoke all on function public.telegram_records(text,text,text,text,bigint) from public,authenticated,service_role;
grant execute on function public.telegram_records(text,text,text,text,bigint) to anon;
alter function public.telegram_records(text,text,text,text,bigint) owner to nexus_tg_records;
revoke create on schema public from nexus_tg_records;
revoke nexus_tg_records from postgres;
