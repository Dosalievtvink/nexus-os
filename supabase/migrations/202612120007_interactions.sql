begin;

create index events_correlation on public.events(workspace_id,correlation_id,created_at,id);

-- Resolve titles at read time. An erased contact has no remaining directory row.
create view public.interaction_objects with (security_invoker=true) as
select e.workspace_id,e.id,e.kind,coalesce(p.name,c.name,t.title,d.title) title,
  t.project_id, (e.archived_at is not null or parent.archived_at is not null) archived
from public.entities e
left join public.projects p on p.id=e.id
left join public.components c on c.id=e.id
left join public.tasks t on t.id=e.id
left join public.entities parent on parent.id=t.project_id
left join public.directory_cards d on d.id=e.id
where coalesce(p.name,c.name,t.title,d.title) is not null;

-- One interaction per committed event. Preserve the direction of the domain edge.
-- Milestones and manual resources have only a project entity.
create view public.interactions with (security_invoker=true) as
with subjects as (
  select ev.workspace_id,ev.id,ev.created_at,ev.correlation_id,ev.source,ev.type action,ev.project_id,
    e.id subject_id,e.kind,
    case
      when e.kind='task' then 'belongs_to'
      when e.kind='contact' then 'related_to'
      when e.kind='document' then 'documented_by'
      when e.kind='component' and ev.source='inventory' then 'assigned_to'
      when e.kind='component' then 'uses'
    end relation
  from public.events ev
  left join public.entities e on e.workspace_id=ev.workspace_id and e.id::text=ev.payload->>'subject_id'
  where ev.source in ('projects','directory','inventory')
), directed as (
  select *,
    case when relation in ('uses','related_to','documented_by') and project_id is not null
      then project_id else coalesce(subject_id,project_id) end src,
    case when relation in ('uses','related_to','documented_by') and project_id is not null then subject_id
         when subject_id is distinct from project_id and relation is not null then project_id end dst
  from subjects
)
select a.workspace_id,a.id,a.created_at,a.correlation_id,a.source,a.action,'success'::text status,
  a.src source_entity_id,a.dst target_entity_id,
  case when a.dst is not null then a.relation end relationship_type
from directed a
join public.interaction_objects s on s.id=a.src and s.workspace_id=a.workspace_id
left join public.interaction_objects t on t.id=a.dst and t.workspace_id=a.workspace_id
where a.dst is null or t.id is not null;

revoke all on public.interaction_objects,public.interactions from public,anon,authenticated;
grant select on public.interaction_objects,public.interactions to authenticated;

-- A single cursor protocol for event history and the current relationships of an object.
-- Never return raw event payloads, fingerprints or relationship metadata.
create function public.activity_page(stream text, filters jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  with feed as (
    select id,workspace_id,created_at,source_entity_id,target_entity_id,relationship_type,
      action,source,correlation_id,status,false hidden
    from public.interactions where stream='interactions'
    union all
    select id,workspace_id,created_at,source_id,target_id,type,
      null,null,null,null,archived_at is not null
    from public.relationships where stream='relationships'
  ), args as (
    select (filters->>'entityId')::uuid entity_id,(filters->>'correlationId')::uuid chain,
      (filters->>'after')::uuid cursor_id,filters->>'q' term
  ), matched as (
    select f.*,to_jsonb(s)-'workspace_id' origin,to_jsonb(t)-'workspace_id' destination,
      (f.hidden or s.archived or coalesce(t.archived,false)) inactive, a.chain is not null ascending_time
    from feed f join public.interaction_objects s on s.id=f.source_entity_id and s.workspace_id=f.workspace_id
    cross join args a
    left join public.interaction_objects t on t.id=f.target_entity_id and t.workspace_id=f.workspace_id
    left join feed cursor_row on cursor_row.id=a.cursor_id and cursor_row.workspace_id=f.workspace_id
    where (f.target_entity_id is null or t.id is not null)
      and (stream='interactions' or filters->>'includeArchived'='1' or
        (not f.hidden and not s.archived and not t.archived))
      and (a.entity_id is null or a.entity_id in (s.id,t.id))
      and (a.chain is null or f.correlation_id=a.chain)
      and (filters->>'id' is null or f.id=(filters->>'id')::uuid)
      and (filters->>'source' is null or f.source=filters->>'source')
      and (a.term is null or strpos(lower(concat_ws(' ',s.title,t.title,f.action,f.relationship_type,
        f.correlation_id::text)),lower(a.term))>0 or (filters->'actions') ? f.action)
      and (a.cursor_id is null or case when a.chain is not null
        then (f.created_at,f.id)>(cursor_row.created_at,cursor_row.id)
        else (f.created_at,f.id)<(cursor_row.created_at,cursor_row.id) end)
    order by case when a.chain is not null then f.created_at end,
      case when a.chain is not null then f.id end,f.created_at desc,f.id desc
    limit 31
  )
  select case when exists(select from public.workspaces) then coalesce(jsonb_agg(
    jsonb_build_object('id',id,'timestamp',created_at,'origin',origin,'destination',destination,
      'relationshipType',relationship_type) ||
    case when stream='interactions' then jsonb_build_object('source',source,'action',action,
      'correlationId',correlation_id,'status',status)
    else jsonb_build_object('hidden',hidden,'inactive',inactive) end
    order by case when ascending_time then created_at end,case when ascending_time then id end,
      created_at desc,id desc),'[]'::jsonb) end from matched
$$;
revoke all on function public.activity_page(text,jsonb) from public,anon;
grant execute on function public.activity_page(text,jsonb) to authenticated;

commit;
