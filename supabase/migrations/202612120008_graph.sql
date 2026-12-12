begin;

-- A standalone card is visible. A card filed only under hidden or archived
-- project links must not reappear in search, the graph or the timeline.
create view public.visible_objects with(security_invoker=true) as
select o.* from public.interaction_objects o
where not o.archived and (o.kind not in ('document','contact') or
  coalesce((select bool_or(r.archived_at is null and e.archived_at is null)
    from public.relationships r join public.entities e on e.id=r.source_id and e.kind='project'
    where r.workspace_id=o.workspace_id and r.target_id=o.id
      and r.type=case o.kind when 'document' then 'documented_by' else 'related_to' end),true));

create table public.graph_state (
  workspace_id uuid not null,
  entity_id uuid primary key,
  revision integer not null check(revision>0),
  x integer check(abs(x::bigint)<=100000),
  y integer check(abs(y::bigint)<=100000),
  request_id uuid not null,
  updated_at timestamptz not null default now(),
  foreign key(workspace_id,entity_id) references public.entities(workspace_id,id),
  check ((x is null)=(y is null))
);
alter table public.graph_state enable row level security;
revoke all on public.graph_state from public,anon,authenticated;
grant select on public.graph_state to authenticated;
create policy read_own on public.graph_state for select to authenticated
  using(workspace_id in (select id from public.workspaces));
create unique index graph_requests on public.events(workspace_id,correlation_id) where source='graph';

-- Keep the original domain projection intact. Manual edges are a distinct source.
alter view public.interactions rename to domain_interactions;
create view public.interactions with(security_invoker=true) as
select * from public.domain_interactions
union all
select e.workspace_id,e.id,e.created_at,e.correlation_id,e.source,e.type,'success',
  s.id,t.id,e.payload->>'relation'
from public.events e
join public.interaction_objects s on s.workspace_id=e.workspace_id and s.id::text=e.payload->>'subject_id'
join public.interaction_objects t on t.workspace_id=e.workspace_id and t.id::text=e.payload->>'target_id'
where e.source='graph';

create view public.visible_events with(security_invoker=true) as
select i.workspace_id,i.id,i.created_at,i.action,i.source,i.correlation_id,
  to_jsonb(s)-'workspace_id' origin,to_jsonb(t)-'workspace_id' destination,
  coalesce(case when s.kind='project' then s.id end,case when t.kind='project' then t.id end,s.project_id) project_id
from public.interactions i
join public.visible_objects s on s.id=i.source_entity_id and s.workspace_id=i.workspace_id
left join public.visible_objects t on t.id=i.target_entity_id and t.workspace_id=i.workspace_id
where (i.target_entity_id is null or t.id is not null)
  and not exists(select from public.relationships r where r.workspace_id=i.workspace_id
    and r.source_id=i.source_entity_id and r.target_id=i.target_entity_id
    and r.type=i.relationship_type and r.archived_at is not null)
  and not exists(select from public.events ev join public.project_materials m
    on m.workspace_id=ev.workspace_id and m.id::text=ev.payload->>'subject_id'
    where ev.id=i.id and m.hidden)
union all
select workspace_id,id,created_at,type,source,correlation_id,null,null,null from public.events
where source in ('core','settings') and type in ('workspace.created','settings.updated','layout.updated','channels.updated');

revoke all on public.visible_objects,public.visible_events,public.interactions from public,anon,authenticated;
grant select on public.visible_objects,public.visible_events,public.interactions to authenticated;

create function public.explore_page(section text,filters jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  cursor_id uuid:=(filters->>'after')::uuid;
  term text:=lower(btrim(filters->>'q'));
  result jsonb;
begin
  if not exists(select from public.workspaces) then return null; end if;
  if section='graph' then
    with visible as (select * from public.visible_objects),
    page as (
      select v.id,(to_jsonb(v)-'workspace_id')||jsonb_build_object(
        'revision',coalesce(g.revision,0),'x',g.x,'y',g.y,'edges',coalesce((
          select jsonb_agg(jsonb_build_object('id',r.id,'target',r.target_id,'type',r.type) order by r.id)
          from public.relationships r join visible t on t.id=r.target_id
          where r.source_id=v.id and r.workspace_id=v.workspace_id and r.archived_at is null),'[]'::jsonb)) item
      from visible v left join public.graph_state g on g.entity_id=v.id
      where cursor_id is null or v.id>cursor_id order by v.id limit 51
    ) select jsonb_agg(item order by id) into result from page;
  elsif section='timeline' then
    with page as (
      select v.* from public.visible_events v
      where (filters->>'projectId' is null or exists(
        select from public.projects p where p.id=(filters->>'projectId')::uuid
          and p.workspace_id=v.workspace_id and p.id in (v.project_id,(v.origin->>'id')::uuid,
            (v.destination->>'id')::uuid,(v.destination->>'project_id')::uuid)))
        and (filters->>'id' is null or v.id=(filters->>'id')::uuid)
        and (cursor_id is null or (v.created_at,v.id)<(select e.created_at,e.id from public.events e where e.id=cursor_id))
      order by v.created_at desc,v.id desc limit 51
    ) select jsonb_agg(to_jsonb(p)-'workspace_id'-'project_id' order by created_at desc,id desc) into result from page p;
  elsif section='search' and length(term) between 1 and 100 then
    with hits as (
      select o.id,0 bucket,jsonb_build_object('id',o.id,'object',to_jsonb(o)-'workspace_id') item
      from public.visible_objects o
      left join public.projects p on p.id=o.id
      left join public.components c on c.id=o.id
      left join public.tasks t on t.id=o.id
      left join public.directory_cards d on d.id=o.id
      where strpos(lower(concat_ws(' ',o.title,p.category,p.description,t.description,c.model,c.category,
        c.manufacturer,c.specs,c.notes,d.category,d.folder,array_to_string(d.tags,' '),d.organization,d.position,
        d.email,d.phone,d.notes)),term)>0
      union all
      select v.id,1,jsonb_build_object('id',v.id,'action',v.action,'timestamp',v.created_at,
        'title',coalesce(v.origin->>'title',v.destination->>'title'))
      from public.visible_events v where (filters->'actions') ? v.action or
        strpos(lower(concat_ws(' ',v.action,v.origin->>'title',v.destination->>'title')),term)>0
    ), page as (
      select * from hits where cursor_id is null or (bucket,id)>(select h.bucket,h.id from hits h where h.id=cursor_id)
      order by bucket,id limit 21
    ) select jsonb_agg(item order by bucket,id) into result from page;
  end if;
  return coalesce(result,'[]'::jsonb);
end $$;
revoke all on function public.explore_page(text,jsonb) from public,anon;
grant execute on function public.explore_page(text,jsonb) to authenticated;

-- Manual graph edits cannot create assignments, move tasks or change the inventory.
create function public.change_graph(command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  space uuid;
  op text:=command->>'action';
  src uuid:=(command->>'id')::uuid;
  dst uuid:=(command->>'target')::uuid;
  edge text:=command->>'type';
  key_id uuid:=(command->>'request_id')::uuid;
  previous public.graph_state%rowtype;
  version integer;
  px integer;
  py integer;
  prior jsonb;
  receipt jsonb;
  fingerprint text;
begin
  select w.id into space from public.workspaces w join public.profiles p on p.id=w.owner_id
    where p.id=auth.uid() and p.active and auth.jwt()->>'aal'='aal2' for update of w;
  if space is null then return jsonb_build_object('error','DENIED'); end if;
  if op is null or op not in ('move','link','unlink') or key_id is null or src is null
    or (op<>'move' and (dst is null or src=dst or edge is null or edge not in ('depends_on','connected_to'))) then
    return jsonb_build_object('error','INVALID');
  end if;
  fingerprint:=encode(sha256(convert_to(command::text,'UTF8')),'hex');
  select payload into prior from public.events where workspace_id=space and source='graph' and correlation_id=key_id;
  if found then
    if prior->>'fingerprint'<>fingerprint then return jsonb_build_object('error','KEY_REUSED'); end if;
    return (prior->'result')||jsonb_build_object('replayed',true);
  end if;
  if not exists(select from public.visible_objects where workspace_id=space and id=src)
    or (op<>'move' and not exists(select from public.visible_objects where workspace_id=space and id=dst)) then
    return jsonb_build_object('error','MISSING');
  end if;
  select * into previous from public.graph_state where workspace_id=space and entity_id=src;
  version:=coalesce(previous.revision,0);
  px:=previous.x; py:=previous.y;
  if op='move' then
    px:=(command->>'x')::integer; py:=(command->>'y')::integer;
    if px is null or py is null then return jsonb_build_object('error','INVALID'); end if;
    if previous.request_id=key_id then
      if previous.x is distinct from px or previous.y is distinct from py then return jsonb_build_object('error','KEY_REUSED'); end if;
      return jsonb_build_object('revision',version,'replayed',true);
    end if;
  end if;
  if version is distinct from (command->>'revision')::integer then return jsonb_build_object('error','GRAPH_CONFLICT'); end if;
  if op='link' then
    insert into public.relationships(workspace_id,source_id,target_id,type) values(space,src,dst,edge)
      on conflict(workspace_id,source_id,target_id,type) do update set archived_at=null
      where public.relationships.archived_at is not null;
    if not found then return jsonb_build_object('error','ALREADY_LINKED'); end if;
  elsif op='unlink' then
    update public.relationships set archived_at=now()
      where workspace_id=space and source_id=src and target_id=dst and type=edge and archived_at is null;
    if not found then return jsonb_build_object('error','MISSING'); end if;
  end if;
  insert into public.graph_state(workspace_id,entity_id,revision,x,y,request_id)
    values(space,src,version+1,px,py,key_id) on conflict(entity_id) do update set
      revision=excluded.revision,x=excluded.x,y=excluded.y,request_id=excluded.request_id,updated_at=now();
  receipt:=jsonb_build_object('revision',version+1,'replayed',false);
  if op<>'move' then
    insert into public.events(workspace_id,type,source,correlation_id,payload)
      values(space,'relationship.'||op||'ed','graph',key_id,jsonb_build_object(
        'subject_id',src,'target_id',dst,'relation',edge,'fingerprint',fingerprint,'result',receipt));
  end if;
  return receipt;
exception when integrity_constraint_violation or data_exception then
  return jsonb_build_object('error','INVALID');
end $$;
revoke all on function public.change_graph(jsonb) from public,anon;
grant execute on function public.change_graph(jsonb) to authenticated;
commit;
