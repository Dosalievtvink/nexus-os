begin;

alter table public.entities drop constraint entities_kind_check;
alter table public.entities add constraint entities_kind_check
  check(kind in ('project','component','task','contact','document'));

-- Each card has one source of truth. Project visibility is a property of the edge.
create table public.directory_cards(
  id uuid primary key,
  workspace_id uuid not null,
  kind text not null check(kind in ('contact','document')),
  revision integer not null default 1 check(revision>0),
  title text not null check(length(btrim(title)) between 1 and 120 and title !~ '[[:cntrl:]]'),
  url text check(length(url)<=600 and url ~ '^https://[^/@[:space:]]+([/?#][^[:space:]]*)?$'),
  category text not null default '' check(length(category)<=64 and category !~ '[[:cntrl:]]'),
  notes text not null default '' check(length(notes)<=3000),
  organization text not null default '' check(length(organization)<=120 and organization !~ '[[:cntrl:]]'),
  position text not null default '' check(length(position)<=120 and position !~ '[[:cntrl:]]'),
  phone text not null default '' check(length(phone)<=40 and phone !~ '[[:cntrl:]]'),
  email text not null default '' check(length(email)<=254 and (email='' or email ~ '^[^@[:space:]]+@[^@[:space:]]+$')),
  folder text not null default '' check(length(folder)<=120 and folder !~ '[[:cntrl:]]'),
  tags text[] not null default '{}' check(cardinality(tags)<=12 and coalesce(array_ndims(tags),1)=1 and array_position(tags,null) is null),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key(workspace_id,id,kind) references public.entities(workspace_id,id,kind),
  check((kind='document' and organization='' and position='' and phone='' and email='')
     or (kind='contact' and folder='' and cardinality(tags)=0))
);
create index directory_kind on public.directory_cards(workspace_id,kind,id);
create index directory_history on public.events(workspace_id,(payload->>'subject_id'),created_at desc)
  where source in ('directory','projects');
create unique index directory_requests on public.events(workspace_id,correlation_id) where source='directory';
alter table public.directory_cards enable row level security;
revoke all on public.directory_cards from public,anon,authenticated;
grant select on public.directory_cards to authenticated;
create policy read_own on public.directory_cards for select to authenticated
  using(workspace_id in (select id from public.workspaces));
create trigger touch before update on public.directory_cards for each row execute function public.touch_row();

create view public.contacts with(security_invoker=true) as
  select id,workspace_id,title,category,organization,position,phone,email,url,notes,revision,created_at,updated_at
  from public.directory_cards where kind='contact';
create view public.documents with(security_invoker=true) as
  select id,workspace_id,title,category,folder,tags,url,notes,revision,created_at,updated_at
  from public.directory_cards where kind='document';
revoke all on public.contacts,public.documents from public,anon,authenticated;
grant select on public.contacts,public.documents to authenticated;

-- Move old references in the same transaction. Do not merge by title, URL or name.
alter table public.project_resources rename to project_materials;
insert into public.entities(id,workspace_id,kind,created_at,updated_at)
  select id,workspace_id,kind,created_at,updated_at from public.project_materials where kind in ('contact','document');
insert into public.directory_cards(id,workspace_id,kind,title,url,created_at,updated_at)
  select id,workspace_id,kind,title,url,created_at,updated_at from public.project_materials where kind in ('contact','document');
insert into public.relationships(workspace_id,source_id,target_id,type,archived_at,created_at,updated_at)
  select workspace_id,project_id,id,case kind when 'contact' then 'related_to' else 'documented_by' end,
    case when hidden then updated_at end,created_at,updated_at
  from public.project_materials where kind in ('contact','document');

-- A lossless move, not a second copy of private fields. An incomplete move aborts the migration.
delete from public.project_materials m using public.directory_cards c,public.relationships r
  where m.id=c.id and c.workspace_id=m.workspace_id and c.kind=m.kind and c.title=m.title and c.url is not distinct from m.url
    and c.created_at=m.created_at and c.updated_at=m.updated_at
    and r.source_id=m.project_id and r.target_id=m.id and (r.archived_at is not null)=m.hidden;
alter table public.project_materials add constraint project_materials_local_only check(kind not in ('contact','document'));

-- Keep the original shape for all project readers and for the quick-add editor.
create view public.project_resources with(security_invoker=true) as
  select id,workspace_id,project_id,kind,title,url,hidden,created_at,updated_at from public.project_materials
  union all
  select c.id,c.workspace_id,p.id,c.kind,c.title,c.url,r.archived_at is not null,
    r.created_at,greatest(r.updated_at,c.updated_at)
  from public.directory_cards c join public.entities e on e.id=c.id
    join public.relationships r on r.target_id=c.id
    join public.projects p on p.id=r.source_id
  where e.archived_at is null and r.type=case c.kind when 'contact' then 'related_to' else 'documented_by' end;
revoke all on public.project_resources from public,anon,authenticated;
grant select on public.project_resources to authenticated;

-- Only change_project, which has already verified and locked the workspace, writes this view.
create function public.write_project_resource() returns trigger language plpgsql security invoker set search_path='' as $$
declare edge text;
begin
  if new.kind not in ('contact','document') then
    if tg_op='INSERT' then
      insert into public.project_materials(workspace_id,project_id,kind,title,url)
        values(new.workspace_id,new.project_id,new.kind,new.title,new.url) returning id into new.id;
    else
      update public.project_materials set title=new.title,url=new.url,hidden=new.hidden
        where workspace_id=old.workspace_id and project_id=old.project_id and id=old.id;
    end if;
    return new;
  end if;
  edge:=case new.kind when 'contact' then 'related_to' else 'documented_by' end;
  if tg_op='INSERT' then
    insert into public.entities(workspace_id,kind) values(new.workspace_id,new.kind) returning id into new.id;
    insert into public.directory_cards(workspace_id,id,kind,title,url)
      values(new.workspace_id,new.id,new.kind,new.title,new.url);
    insert into public.relationships(workspace_id,source_id,target_id,type)
      values(new.workspace_id,new.project_id,new.id,edge);
  else
    if new.hidden is distinct from old.hidden then
      update public.relationships set archived_at=case when new.hidden then now() end
        where workspace_id=old.workspace_id and source_id=old.project_id and target_id=old.id and type=edge;
    elsif exists(select from public.relationships where workspace_id=old.workspace_id
         and target_id=old.id and type=edge and source_id<>old.project_id) then
      -- A legacy local edit must not silently update a shared card.
      raise check_violation;
    end if;
    update public.directory_cards set title=new.title,url=new.url,revision=revision+1
      where workspace_id=old.workspace_id and id=old.id and kind=old.kind;
  end if;
  return new;
end $$;
revoke all on function public.write_project_resource() from public,anon,authenticated;
create trigger project_resource_write instead of insert or update on public.project_resources
  for each row execute function public.write_project_resource();

create function public.directory_page(card_kind text, selected uuid default null, after_id uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  with cards as (
    select c.*,e.archived_at from public.directory_cards c join public.entities e on c.id=e.id
    where c.kind=card_kind and (selected is null or c.id=selected) and (after_id is null or c.id>after_id)
    order by c.id limit 41
  )
  select case when exists(select from public.workspaces) then coalesce(jsonb_agg(
    (to_jsonb(c)-'workspace_id') || jsonb_build_object(
      'projects',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'hidden',r.archived_at is not null,
        'archived',e.archived_at is not null) order by p.name,p.id)
        from public.relationships r join public.projects p on p.id=r.source_id join public.entities e on e.id=p.id
        where r.target_id=c.id and r.type=case c.kind when 'contact' then 'related_to' else 'documented_by' end),'[]'::jsonb),
      'activity',case when selected is null then '[]'::jsonb else coalesce((
        select jsonb_agg(to_jsonb(h) order by h.created_at desc,h.id desc) from (
          select ev.id,ev.created_at,ev.type,ev.project_id from public.events ev
          where ev.workspace_id=c.workspace_id and ev.source in ('directory','projects')
            and ev.payload->>'subject_id'=c.id::text order by ev.created_at desc,ev.id desc limit 50
        ) h),'[]'::jsonb) end
    ) order by c.id),'[]'::jsonb) end from cards c
$$;
revoke all on function public.directory_page(text,uuid,uuid) from public,anon;
grant execute on function public.directory_page(text,uuid,uuid) to authenticated;

create function public.change_card(command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  op text:=command->>'action';
  card_kind text:=command->>'kind';
  f jsonb:=command->'fields';
  space uuid;
  pid uuid;
  cid uuid;
  request_key uuid;
  version integer;
  archived boolean;
  edge text;
  prior jsonb;
  fingerprint text;
  result jsonb;
  verb text;
  labels text[];
begin
  select w.id into space from public.workspaces w join public.profiles pr on pr.id=w.owner_id
    where pr.id=auth.uid() and pr.active and auth.jwt()->>'aal'='aal2' for update of w;
  if space is null then return jsonb_build_object('error','DENIED'); end if;
  if op is null or op not in ('create','update','link','unlink','archive','restore','erase') or
     card_kind is null or card_kind not in ('contact','document') or command->>'request_id' is null then
    return jsonb_build_object('error','INVALID');
  end if;
  request_key:=(command->>'request_id')::uuid;
  edge:=case card_kind when 'contact' then 'related_to' else 'documented_by' end;
  fingerprint:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
  select payload into prior from public.events where workspace_id=space and source='directory' and correlation_id=request_key;
  if found then
    if prior->>'fingerprint'<>fingerprint then return jsonb_build_object('error','KEY_REUSED'); end if;
    return (prior->'result')||jsonb_build_object('replayed',true);
  end if;

  if op<>'create' then
    cid:=(command->>'id')::uuid;
    select c.revision,e.archived_at is not null into version,archived
      from public.directory_cards c join public.entities e on e.id=c.id
      where c.id=cid and c.kind=card_kind and c.workspace_id=space for update of c;
    if not found then return jsonb_build_object('error','MISSING'); end if;
    if version is distinct from (command->>'revision')::integer then return jsonb_build_object('error','CARD_CONFLICT'); end if;
    if archived<>(op in ('restore','erase')) then return jsonb_build_object('error','ARCHIVED'); end if;
  end if;
  if op in ('link','unlink') or (op='create' and command->>'project_id' is not null) then
    pid:=(command->>'project_id')::uuid;
    select e.archived_at is not null into archived from public.projects p join public.entities e on e.id=p.id
      where p.workspace_id=space and p.id=pid for update of p;
    if not found then return jsonb_build_object('error','MISSING'); end if;
    if archived then return jsonb_build_object('error','ARCHIVED'); end if;
  end if;

  if op in ('create','update') then
    if f->>'title' is null or (f->>'url' is not null and f->>'url' !~ '^https://[^/@[:space:]]+([/?#][^[:space:]]*)?$') then
      return jsonb_build_object('error','INVALID');
    end if;
    if card_kind='document' then
      if jsonb_typeof(f->'tags') is distinct from 'array' then return jsonb_build_object('error','INVALID'); end if;
      labels:=array(select btrim(value) from jsonb_array_elements_text(f->'tags'));
      if exists(select from unnest(labels) t where length(t) not between 1 and 32 or t ~ '[[:cntrl:],]')
        or (select count(distinct lower(t)) from unnest(labels) t)<>cardinality(labels) then
        return jsonb_build_object('error','INVALID');
      end if;
    end if;
    if op='create' then
      insert into public.entities(workspace_id,kind) values(space,card_kind) returning id into cid;
      insert into public.directory_cards(workspace_id,id,kind,title) values(space,cid,card_kind,btrim(f->>'title'));
    end if;
    update public.directory_cards set title=btrim(f->>'title'),url=f->>'url',category=btrim(f->>'category'),
      notes=f->>'notes',organization=coalesce(btrim(f->>'organization'),''),
      position=coalesce(btrim(f->>'position'),''),phone=coalesce(btrim(f->>'phone'),''),
      email=coalesce(btrim(f->>'email'),''),folder=coalesce(btrim(f->>'folder'),''),tags=coalesce(labels,'{}')
      where workspace_id=space and id=cid;
  end if;

  if pid is not null then
    if op='unlink' then
      update public.relationships set archived_at=now()
        where workspace_id=space and source_id=pid and target_id=cid and type=edge and archived_at is null;
      if not found then return jsonb_build_object('error','MISSING'); end if;
    else
      insert into public.relationships(workspace_id,source_id,target_id,type)
        values(space,pid,cid,edge) on conflict(workspace_id,source_id,target_id,type)
        do update set archived_at=null where public.relationships.archived_at is not null;
      if not found then return jsonb_build_object('error','ALREADY_LINKED'); end if;
    end if;
    update public.projects set revision=revision+1 where workspace_id=space and id=pid;
  elsif op in ('archive','restore','update') then
    if op<>'update' then
      update public.entities set archived_at=case when op='archive' then now() end
        where workspace_id=space and id=cid;
    end if;
    update public.projects set revision=revision+1 where workspace_id=space and id in
      (select source_id from public.relationships where workspace_id=space and target_id=cid and type=edge);
  elsif op='erase' then
    if card_kind<>'contact' or command->>'confirm' is distinct from 'УДАЛИТЬ' then
      return jsonb_build_object('error','INVALID');
    end if;
    -- The archived entity and the anonymous event stream remain. No copy of contact fields on the edges.
    update public.relationships set archived_at=now()
      where workspace_id=space and (target_id=cid or source_id=cid) and archived_at is null;
    delete from public.directory_cards where workspace_id=space and id=cid and kind='contact';
  end if;

  version:=coalesce(version,0)+1;
  if op not in ('erase','create') then
    update public.directory_cards set revision=version where workspace_id=space and id=cid;
  end if;
  verb:=case when op in ('link','unlink') then op||'ed' else op||'d' end;
  result:=jsonb_build_object('id',cid,'revision',version,'replayed',false);
  insert into public.events(workspace_id,project_id,source,type,correlation_id,payload)
    values(space,pid,'directory',card_kind||'.'||verb,request_key,
      jsonb_build_object('subject_id',cid,'fingerprint',fingerprint,'result',result));
  return result;
exception when integrity_constraint_violation or data_exception then
  return jsonb_build_object('error','INVALID');
end $$;
revoke all on function public.change_card(jsonb) from public,anon;
grant execute on function public.change_card(jsonb) to authenticated;

-- Use one combined history for all linked modules without duplicating events.
alter function public.project_page(uuid,boolean,integer) rename to project_before_directory;
create function public.project_page(selected uuid default null, board boolean default false, start_at integer default 0)
returns jsonb language sql stable security invoker set search_path='' as $$
  with original as (select public.project_before_directory(selected,board,start_at) items)
  select case when selected is null or items is null or items='[]'::jsonb then items else
    jsonb_set(items,'{0,activity}',coalesce((
      select jsonb_agg(to_jsonb(h) order by h.created_at desc,h.id desc)
        from (select ev.id,ev.type,ev.created_at,ev.payload->>'subject_id' as subject_id
          from public.events ev where ev.project_id=selected and ev.source in ('projects','inventory','directory')
          order by ev.created_at desc,ev.id desc limit 50) h),'[]'::jsonb)) end from original
$$;
revoke all on function public.project_page(uuid,boolean,integer) from public,anon;
grant execute on function public.project_page(uuid,boolean,integer) to authenticated;

commit;
