begin;

-- Keep the object metadata in Storage. Project one interaction per immutable file
-- version, without copying paths, filenames or content into the event stream.
do $history$
declare
  projection text:=$view$
create or replace view public.interactions with(security_invoker=true) as
select * from public.domain_interactions
union all
select e.workspace_id,e.id,e.created_at,e.correlation_id,e.source,e.type,'success',
  s.id,t.id,e.payload->>'relation'
from public.events e
join public.interaction_objects s on s.workspace_id=e.workspace_id and s.id=e.subject_entity
join public.interaction_objects t on t.workspace_id=e.workspace_id and t.id=e.target_entity
where e.source='graph'
union all
select e.workspace_id,e.id,e.created_at,e.correlation_id,e.source,e.type,
  case when e.type in ('device.command.queued','device.command.published', 'device.command.accepted',
      'display.queued','display.published','display.accepted') then 'pending'
    when e.type like 'device.command.%' and e.type<>'device.command.completed' then 'failed'
    when e.type like 'display.%' and e.type<>'display.completed' then 'failed'
    else 'success' end,
  d.id,null,null
from public.events e join public.devices d on d.workspace_id=e.workspace_id and d.id=e.subject_entity
where e.source='gateway'
union all
select e.workspace_id,e.id,e.created_at,e.correlation_id,e.source,e.type,'success',
  coalesce(e.subject_entity,e.workspace_id),null,null
from public.events e where e.source in ('core','settings','notifications')
$view$;
begin
  if to_regclass('storage.objects') is not null then
    if not has_table_privilege('authenticated','storage.objects','select') or
       not exists(select from pg_class where oid='storage.objects'::regclass and relrowsecurity) then
      raise exception 'Private Storage with authenticated metadata access required';
    end if;
    projection:=projection||$objects$
union all
select c.workspace_id,o.id,o.created_at,o.id,'directory','document.uploaded','success',
  c.id,null,null
from storage.objects o join public.directory_cards c
  on c.workspace_id::text=split_part(o.name,'/',1) and c.id::text=split_part(o.name,'/',2)
where o.bucket_id='nexus-vault' and c.kind='document'
  and o.name ~ '^[a-f0-9-]{36}/[a-f0-9-]{36}/[a-f0-9]{64}_[a-zA-Z0-9_-]{1,180}[.](pdf|png|jpg|txt|md)$'
$objects$;
  elsif to_regnamespace('nexus_lab') is null then
    raise exception 'Storage service missing';
  end if;
  execute projection;
end $history$;

create or replace function public.explore_page(section text,filters jsonb)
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
          and p.workspace_id=v.workspace_id and (p.id in (v.project_id,(v.origin->>'id')::uuid,
            (v.destination->>'id')::uuid,(v.destination->>'project_id')::uuid)
            or (v.action='document.uploaded' and exists(
              select from public.relationships r join public.visible_objects project on project.id=r.source_id
              where r.workspace_id=p.workspace_id and r.source_id=p.id and r.type='documented_by'
                and r.target_id=(v.origin->>'id')::uuid and r.archived_at is null))
            or (v.source in ('gateway','notifications') and exists(
              select from public.relationships r join public.visible_objects o on o.id=r.source_id
              where r.workspace_id=p.workspace_id and r.source_id=p.id and r.type='contains'
              and r.target_id=(v.origin->>'id')::uuid and r.archived_at is null)))))
        and (filters->>'id' is null or v.id=(filters->>'id')::uuid)
        and (cursor_id is null or (v.created_at,v.id)<(select e.created_at,e.id from public.visible_events e where e.id=cursor_id))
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

commit;
